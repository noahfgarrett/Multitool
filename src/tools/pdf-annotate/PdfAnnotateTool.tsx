import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo, memo } from 'react'
import { FileDropZone } from '@/components/common/FileDropZone.tsx'
import { Button } from '@/components/common/Button.tsx'
import { Modal } from '@/components/common/Modal.tsx'
import { ColorPicker } from '@/components/common/ColorPicker.tsx'
import { useAppStore } from '@/stores/appStore.ts'
import { usePdfAnnotateState } from './usePdfAnnotateState.ts'
import type { ToolPreset } from './usePdfAnnotateState.ts'
import { useKeyboardShortcuts } from './useKeyboardShortcuts.ts'
import { exportAnnotatedPdf, buildAnnotatedPdfBytes } from './exportPdf.ts'
import { findTextMatches, reconcileFindIndex } from './findUtils.ts'
import type { FindTextItem } from './findUtils.ts'
import { createTesseractWorker, recognizeCanvasWithPaddle, recognizeCanvasWithTesseract, tesseractBlocksToWords } from '@/utils/ocr/runtime.ts'
import { getPDFDocument, loadPDFFile, renderPageToCanvas, generateThumbnail, removePDFFromCache, extractPositionedText, getAllPageDimensions, validatePageRange, isRenderingCancelled, getMaxRenderScale, renderPageTile, getMaxCanvasPixels, cancelCanvasRender, prefetchPDFPages } from '@/utils/pdf.ts'
import { buildTileGrid, getTileCanvasBytes, releaseTile, teardownTileGrid } from './tileRendering.ts'
import type { PageTile } from './tileRendering.ts'
import { getPagesToRelease } from './pageResourceWindow.ts'
import { collapseCanvasForRelease, restoreCanvasForRender } from './canvasResourceState.ts'
import { getTileItemsToReleaseForBudget } from './tileBudget.ts'
import type { TileBudgetItem } from './tileBudget.ts'
import { closestPage, pagesInWindow } from './viewportResourceWindow.ts'
import { getTileRenderPriority, insertTileRenderJob } from './tileRenderQueue.ts'
import { shouldUseTileRendering } from './tileRenderingStrategy.ts'
import { getPagesToRenderInProtectedWindow } from './pageRenderScheduling.ts'
import { touchRecentPageCluster } from './recentPageCache.ts'
import { shouldReleaseInactiveTile } from './tileReleasePolicy.ts'
import { getPagesToPrefetchAround } from './pagePrefetchWindow.ts'
import { getMiddleMousePanCursor, getPannedScrollPosition, shouldHandleMiddleMousePan } from './middleMousePan.ts'
import { pinchFrame, maxScroll } from './pinchMath.ts'
import type { PinchStart } from './pinchMath.ts'
import { downloadBlob } from '@/utils/download.ts'
import { saveSession, loadSession, clearSession, computeFileHash } from './storage.ts'
import type { PdfAnnotateSession } from './storage.ts'
import { formatFileSize } from '@/utils/fileReader.ts'
// PDFFile type used in usePdfAnnotateState
import {
  Download, RotateCcw, RotateCw, Undo2, Redo2,
  Eraser, Highlighter,
  ZoomIn, ZoomOut, Maximize, ChevronDown, ChevronLeft, ChevronRight, PanelLeft,
  X, Ruler, TextSelect, MousePointer2, Strikethrough, List,
  Search, Crop, Tag, Printer, FileSpreadsheet, StickyNote as StickyNoteIcon,
  MessageCircle, Mail, FileText, ScanText, Layers, ImagePlus, Eye, EyeOff, Plus, Trash2,
  Copy, BookOpen, Blend, Star, MoreHorizontal, ChevronsLeft, ChevronsRight,
  Maximize2, Minimize2, Pin, Check,
  AlignStartHorizontal, AlignCenterHorizontal, AlignEndHorizontal,
  AlignStartVertical, AlignCenterVertical, AlignEndVertical,
  AlignHorizontalSpaceBetween, AlignVerticalSpaceBetween,
  Save, FolderOpen,
} from 'lucide-react'

// ── Extracted modules ─────────────────────────────────
import type { ToolType, Point, Annotation, AnnotationLayer, PageAnnotations, Measurement, CalibrationState, HandleId, PageRefs, MeasureMode, PolyMeasurement, CountGroup, CommentThread, CommentStatus, StickyNote, ExportMode, Comment as CommentType } from './types.ts'
import {
  RENDER_SCALE, MAX_HISTORY, HANDLE_SIZE, DEFAULT_TEXTBOX_W, DEFAULT_TEXTBOX_H, DEFAULT_FONT_SIZE,
  ANN_COLORS, HIGHLIGHT_COLORS, ZOOM_PRESETS, STAMP_PRESETS,
  DRAW_TOOLS, TEXT_TOOLS, DRAW_TYPES, TEXT_TYPES,
  PDF_FONT_MAP, CURSOR_MAP, HANDLE_CURSOR_MAP,
  genId,
  MEASURE_MODES, STICKY_NOTE_COLORS, COMMENT_STATUS_COLORS,
  saveWithPicker,
} from './types.ts'
import {
  getHandles, hitTestHandle, ptSegDist, hitTest,
  pathHitsCircle, splitPathByEraser, shapeToPolyline, getAnnotationBounds,
  snapToContent, rotatePoint,
  isPointInAnyTextItem, findIntersectingTextItems, flowSelectTextItems,
  hitTestMeasurementLabel, alignAnnotations,
} from './geometry.ts'
import type { AlignmentType } from './geometry.ts'
import {
  drawCloudEdge, drawAnnotation, drawSelectionUI, drawMeasurement, drawInk,
} from './drawing.ts'
import { snapToEdge } from './edgeSnapping.ts'
import { computeSnapGuides, boundsFromRect } from './snapGuides.ts'
import type { SnapGuide } from './snapGuides.ts'
import { drawPolylength, drawAreaPolygon, drawAngleMeasurement, drawMeasurementGroups } from './measurementDrawing.ts'
import { printAnnotatedPDF } from './printUtil.ts'
import { exportMeasurementsToCSV, gatherMeasurementData } from './csvExport.ts'
import { drawStickyNotePin, drawStickyNoteExpanded, hitTestStickyNote } from './stickyNoteDrawing.ts'
import { ChatBubble } from './ChatBubble.tsx'
import CommentsPanel from './CommentsPanel.tsx'
import { ExportModal } from './ExportModal.tsx'
import { EmailModal } from './EmailModal.tsx'
import { readReviewData, removeReviewAppearance } from './metadataEmbed.ts'
import { sendAnnotatedPDF } from './emailUtil.ts'
import { generateMarkupReport, generateMarkupCSV } from './markupReport.ts'
import MarkupsList from './MarkupsList.tsx'
import { CompareMode } from './CompareMode.tsx'
import { StampLibrary } from './StampLibrary.tsx'
// getUserProfile and UserProfile are used in usePdfAnnotateState
import { createPortal } from 'react-dom'
import { TextToolbar } from './TextToolbar.tsx'
import { ArrowHandles } from './ArrowHandles.tsx'
import { dragTextBox, fitTextBox, nextArrow, placeTextBox, textLayout } from './textLayout.ts'
import {
  MobilePeekBar, MobileTopOverlay, MobileThumbSheet, MobileLongPressPopover,
  type MobileCoreTool,
} from './MobileChrome.tsx'

const PAGE_RESOURCE_KEEP_RADIUS = 1
const PAGE_RESOURCE_CLEANUP_DELAY_MS = 120
const PAGE_RENDER_ROOT_MARGIN_PX = 1000
const ACTIVE_SCROLL_RENDER_IDLE_MS = 90
const RECENT_READABLE_PAGE_KEEP_LIMIT = 8
const RECENT_READABLE_PAGE_NEIGHBOR_RADIUS = 1
const PAGE_PROXY_PREFETCH_DELAY_MS = 40
const PAGE_PROXY_PREFETCH_AHEAD_COUNT = 2
const PAGE_PROXY_PREFETCH_BEHIND_COUNT = 1
const PAGE_GAP_PX = 24
const TILE_CANVAS_BUDGET_BYTES = 256 * 1024 * 1024
const PROGRESSIVE_TILE_MIN_PIXELS = 1.5 * 1024 * 1024
const PROGRESSIVE_TILE_MIN_AXIS_PX = 1800
const MAX_CONCURRENT_TILE_RENDERS = 2
const TILE_PREFERRED_MAX_DIM_PX = 1536
const TILE_RENDER_ROOT_MARGIN_PX = 500

// ── Thumbnail sidebar item ──────────────────────────────

const ThumbnailItem = memo(function ThumbnailItem({ pageNum, thumbnail, isCurrent, isSelected, hasAnnotations, onVisible, onClick, onDoubleClick }: {
  pageNum: number
  thumbnail?: string
  isCurrent: boolean
  isSelected: boolean
  hasAnnotations: boolean
  onVisible: (pageNum: number) => void
  onClick: (pageNum: number) => void
  onDoubleClick: (pageNum: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (thumbnail) return
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) { onVisible(pageNum); observer.disconnect() } },
      { rootMargin: '200px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbnail])

  return (
    <div
      ref={ref}
      onClick={() => onClick(pageNum)}
      onDoubleClick={() => onDoubleClick(pageNum)}
      className={`cursor-pointer rounded-md overflow-hidden border-2 transition-colors ${
        isCurrent ? 'border-[#14B8A6]' :
        isSelected ? 'border-[#14B8A6]/50' :
        'border-transparent hover:border-white/20'
      }`}
    >
      {thumbnail ? (
        <img src={thumbnail} alt={`Page ${pageNum}`} className="w-full h-auto" draggable={false} />
      ) : (
        <div className="w-full aspect-[3/4] bg-white/[0.04] flex items-center justify-center">
          <span className="text-[10px] text-white/30">Loading...</span>
        </div>
      )}
      <div className="text-center text-[10px] text-white/40 py-0.5">
        {pageNum}
        {hasAnnotations && <span className="text-[8px] text-[#14B8A6] ml-0.5">●</span>}
      </div>
    </div>
  )
})

// ── Highlight rect overlap test ───────────────────────

type HlRect = { x: number; y: number; w: number; h: number }

function twoRectsOverlap(a: HlRect, b: HlRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

function rectsOverlap(
  existingRects: HlRect[],
  newRects: HlRect[],
): boolean {
  for (const nr of newRects) {
    for (const er of existingRects) {
      if (twoRectsOverlap(nr, er)) return true
    }
  }
  return false
}

// ── Annotation label helper ────────────────────────────

function annLabel(ann: Annotation): string {
  if (ann.stampType === 'DATE') return `Stamp: ${ann.text || new Date().toLocaleDateString()}`
  if (ann.stampType) return `Stamp: ${ann.stampType}`
  if (ann.text) return ann.text.slice(0, 30).replace(/\n/g, ' ')
  return ann.type.charAt(0).toUpperCase() + ann.type.slice(1)
}

// ── Layer row component ──────────────────────────────────

const LAYER_COLOR_PRESETS = ['#6B7280', '#EF4444', '#14B8A6', '#EAB308', '#22C55E', '#3B82F6', '#8B5CF6', '#EC4899', '#000000']

const LayerRow = memo(function LayerRow({ layer, isActive, annotationCount, onSetActive, onToggleVisibility, onDelete, onRename, onColorChange }: {
  layer: AnnotationLayer
  isActive: boolean
  annotationCount: number
  onSetActive: () => void
  onToggleVisibility: () => void
  onDelete: () => void
  onRename: (name: string) => void
  onColorChange: (color: string) => void
}) {
  const [isEditing, setIsEditing] = useState(false)
  const [editValue, setEditValue] = useState(layer.name)
  const [showColorPicker, setShowColorPicker] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const commitRename = () => {
    const trimmed = editValue.trim()
    if (trimmed && trimmed !== layer.name) {
      onRename(trimmed)
    } else {
      setEditValue(layer.name)
    }
    setIsEditing(false)
  }

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [isEditing])

  return (
    <div
      className={`group flex items-center gap-2 px-3 py-1.5 text-xs cursor-pointer transition-colors ${
        isActive ? 'bg-[#14B8A6]/10 text-[#14B8A6]' : 'text-white/60 hover:bg-white/[0.04]'
      }`}
      onClick={() => onSetActive()}
    >
      <button
        onClick={(e) => { e.stopPropagation(); onToggleVisibility() }}
        className="p-0.5 text-white/40 hover:text-white"
        title={layer.visible ? 'Hide layer' : 'Show layer'}
      >
        {layer.visible ? <Eye size={12} /> : <EyeOff size={12} />}
      </button>
      {/* Color dot — clickable for color editing */}
      <div className="relative flex-shrink-0">
        <button
          onClick={(e) => { e.stopPropagation(); setShowColorPicker(prev => !prev) }}
          className="w-2.5 h-2.5 rounded-full border border-white/10 hover:scale-125 transition-transform"
          style={{ backgroundColor: layer.color }}
          title="Change layer color"
        />
        {showColorPicker && (
          <div
            className="absolute left-0 top-5 z-50 bg-[#001a24] border border-white/10 rounded-lg shadow-xl p-2 flex gap-1 flex-wrap w-[120px]"
            onClick={(e) => e.stopPropagation()}
          >
            {LAYER_COLOR_PRESETS.map(c => (
              <button
                key={c}
                onClick={() => { onColorChange(c); setShowColorPicker(false) }}
                className={`w-4 h-4 rounded-sm transition-all ${layer.color === c ? 'scale-110 ring-1 ring-white/40' : 'hover:scale-110'}`}
                style={{ backgroundColor: c }}
                title={c}
              />
            ))}
          </div>
        )}
      </div>
      {/* Name — double-click to edit */}
      {isEditing ? (
        <input
          ref={inputRef}
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitRename()
            if (e.key === 'Escape') { setEditValue(layer.name); setIsEditing(false) }
          }}
          onClick={(e) => e.stopPropagation()}
          className="flex-1 min-w-0 bg-white/[0.08] border border-white/[0.15] rounded px-1 py-0 text-xs text-white outline-none focus:border-[#14B8A6]/50"
        />
      ) : (
        <span
          className="flex-1 truncate"
          onDoubleClick={(e) => { e.stopPropagation(); setEditValue(layer.name); setIsEditing(true) }}
          title="Double-click to rename"
        >
          {layer.name}
          {annotationCount > 0 && (
            <span className="text-white/30 ml-1">({annotationCount})</span>
          )}
        </span>
      )}
      {layer.id !== 'default' && (
        <button
          onClick={(e) => { e.stopPropagation(); onDelete() }}
          className="p-0.5 text-white/20 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-all"
          title="Delete layer"
        >
          <Trash2 size={10} />
        </button>
      )}
      {isActive && !isEditing && (
        <span className="text-[8px] text-[#14B8A6]/50 font-bold">ACTIVE</span>
      )}
    </div>
  )
})

// Keep DOM handlers and long-lived observers stable while reading the most
// recent committed React state (including after a delayed PDF or image render).
function useStableCallback<Args extends unknown[], Result>(fn: (...args: Args) => Result) {
  const latest = useRef(fn)
  useLayoutEffect(() => { latest.current = fn })
  return useCallback((...args: Args) => latest.current(...args), [])
}

// ── Component ──────────────────────────────────────────

export default function PdfAnnotateTool() {
  const S = usePdfAnnotateState()
  const {
    addToast, focusMode, setFocusMode,
    pdfFile, setPdfFile, currentPage, setCurrentPage,
    activeTool, setActiveTool, color, setColor,
    strokeWidth, setStrokeWidth, opacity, setOpacity,
    fontSize, setFontSize, zoom, setZoom,
    annotations, setAnnotations,
    layers, setLayers, activeLayerId, setActiveLayerId,
    layersPanelOpen, setLayersPanelOpen,
    isExporting, setIsExporting,
    loadError, setLoadError, exportError, setExportError,
    fontFamily, setFontFamily, bold, setBold,
    italic, setItalic, underline, setUnderline,
    strikethrough, setStrikethrough, textBgColor, setTextBgColor,
    lineSpacing, setLineSpacing, textAlign, setTextAlign,
    superscript, setSuperscript, subscript, setSubscript,
    listType, setListType, canvasCursor, setCanvasCursor,
    selectTextToolbar, setSelectTextToolbar,
    clipboardRef, hoveredAnnId, setHoveredAnnId, hoveredAnnIdRef,
    contextMenu, setContextMenu,
    annListOpen, setAnnListOpen,
    findQuery, setFindQuery, findOpen, setFindOpen,
    findMatches, setFindMatches, findIdx, setFindIdx,
    findCacheTick, setFindCacheTick,
    findCaseSensitive, setFindCaseSensitive,
    ocrScanning, setOcrScanning, ocrPagesRef, ocrAbortRef,
    ocrRegionStartRef, ocrRegionPreviewRef,
    ocrRegionResult, setOcrRegionResult,
    ocrRegionScanning, setOcrRegionScanning,
    stampDropdownOpen, setStampDropdownOpen,
    activeStampPreset, setActiveStampPreset,
    cropRegions, setCropRegions,
    pageInputActive, setPageInputActive, copiedStyleRef,
    shapesDropdownOpen, setShapesDropdownOpen,
    activeDraw, setActiveDraw,
    activeText, setActiveText,
    toolPresets, setToolPresets, presetsOpen, setPresetsOpen,
    bookmarks, setBookmarks, bookmarksOpen, setBookmarksOpen,
    markupsListOpen, setMarkupsListOpen,
    compareOpen, setCompareOpen,
    stampLibraryOpen, setStampLibraryOpen,
    moreMenuOpen, setMoreMenuOpen, moreMenuRef,
    toolbarExpanded, setToolbarExpanded, moreToolsOpen, setMoreToolsOpen,
    isTouchDevice, drawerOpen, setDrawerOpen,
    drawerPinned, setDrawerPinned,
    isMobile,
    mobileTopOverlayOpen, setMobileTopOverlayOpen,
    mobileThumbSheetOpen, setMobileThumbSheetOpen,
    mobileLongPressPopover, setMobileLongPressPopover,
    drawerShapesOpen, setDrawerShapesOpen,
    drawerMeasureOpen, setDrawerMeasureOpen,
    drawerStampOpen, setDrawerStampOpen,
    drawerMoreToolsOpen, setDrawerMoreToolsOpen,
    exportWatermark, setExportWatermark,
    exportWatermarkOpacity, setExportWatermarkOpacity,
    zoomDropdownOpen, setZoomDropdownOpen,
    recentColors, addRecentColor,
    straightLineMode, setStraightLineMode,
    fillColor, setFillColor, cornerRadius, setCornerRadius,
    dashPattern, setDashPattern, arrowStart, setArrowStart,
    eraserRadius, setEraserRadius, eraserMode, setEraserMode,
    eraserModsRef, eraserHoverIdsRef, canvasSnapshotRef,
    pageRotations, setPageRotations,
    selectedAnnId, setSelectedAnnId,
    selectedAnnIds, setSelectedAnnIds,
    editingTextId, setEditingTextId,
    textareaRef, editingTextIdRef, preHighlightRef, dblClickRef,
    textDragRef, generalDragRef, rotationDragRef,
    isDraggingAnn, setIsDraggingAnn, isOverTrash, setIsOverTrash, trashZoneRef,
    selectedArrowIdx, setSelectedArrowIdx,
    cloudPreviewRef, cloudLastClickRef,
    measurements, setMeasurements,
    calibration, setCalibration,
    calibrateModalOpen, setCalibrateModalOpen,
    calibrateMeasureId, setCalibrateMeasureId,
    calibrateValue, setCalibrateValue,
    calibrateUnit, setCalibrateUnit,
    measureStartRef, measurePreviewRef,
    selectedMeasureId, setSelectedMeasureId,
    measureMode, setMeasureMode,
    measureDropdownOpen, setMeasureDropdownOpen,
    measureDropdownRef,
    polyMeasurements, setPolyMeasurements,
    polyPointsRef, polyPreviewRef,
    countGroups, setCountGroups,
    activeCountGroup, setActiveCountGroup,
    countGroupModalOpen, setCountGroupModalOpen,
    countGroupLabel, setCountGroupLabel,
    countGroupColor, setCountGroupColor,
    edgeSnappingEnabled, setEdgeSnappingEnabled,
    precisionSnapMode, setPrecisionSnapMode,
    measureSnapActiveRef,
    isPrinting, setIsPrinting,
    commentThreads, setCommentThreads,
    stickyNotes, setStickyNotes,
    activeStickyColor, setActiveStickyColor,
    chatBubbleTarget, setChatBubbleTarget,
    commentsPanelOpen, setCommentsPanelOpen,
    userProfileRef,
    exportModalOpen, setExportModalOpen,
    emailModalOpen, setEmailModalOpen,
    sidebarOpen, setSidebarOpen,
    thumbnails, setThumbnails,
    selectedThumbPage, setSelectedThumbPage,
    loadingThumbs,
    pageRefsMap, pageDimsMap, renderedPagesRef,
    activePageRef, maxCanvasWidthRef, observerRef,
    scrollRef, innerRef, zoomLayoutRef, paddedWrapperRef, gestureTransformRef, pinchCommitRef, pageTileGridsRef, pendingOldTileGridsRef, zoomRef, focusModeRef, currentPageRef,
    panRef, spaceHeldRef,
    shapesDropdownRef, zoomDropdownRef,
    stampDropdownRef, contextMenuRef,
    hoverPosRef, eraserCursorDivRef, tooltipDivRef,
    cropDrawRef, pageRenderScaleRef, findInputRef,
    isDrawingRef, currentPtsRef, currentPressureRef,
    pendingImageRef, imageStampCacheRef,
    pdfFileRef, fileHashRef, pageRotationsRef,
    dimsReady, setDimsReady,
    pendingScrollRef, restoringSessionRef, initialFitDoneRef,
    textItemsCacheRef, textHighlightStartRef,
    textHighlightPreviewRectsRef,
    selectTextStartRef, selectTextRectsRef,
    activeHighlight, setActiveHighlight,
    historyRef, historyIdxRef, forceRender,
    canUndo, canRedo, isDrawTool, isTextTool, currentRotation,
    findCommittedQuery, setFindCommittedQuery,
    activeTouchIdsRef, touchPositionsRef,
    pinchActiveRef, pinchStartZoomRef, pinchStartDistRef,
    pinchLocalZoomRef, pinchRafIdRef, pinchPendingRef,
    pinchOriginRef, pinchMidClientRef, pinchStartMidClientRef,
    pinchStartScrollRef, pinchBoundsRef,
    pointBufferRef, rafIdRef, rafRunningRef, activeCtxCacheRef,
    annPageMap, totalAnnotationCount,
  } = S
  const resourceCleanupTimerRef = useRef<number | null>(null)
  const pendingResourceCleanupCenterRef = useRef<number | null>(null)
  const tileRenderQueueRef = useRef<Array<{ job: () => Promise<void>; priority: number; sequence: number }>>([])
  const tileRenderSequenceRef = useRef(0)
  const activeTileRenderCountRef = useRef(0)
  const activeScrollRenderPauseRef = useRef(false)
  const scrollRenderIdleTimerRef = useRef<number | null>(null)
  const pageProxyPrefetchTimerRef = useRef<number | null>(null)
  const recentReadablePagesRef = useRef<number[]>([])
  const lastScrollTopRef = useRef(0)
  const scrollIdleCenterPageRef = useRef(1)
  const scrollDirectionRef = useRef<'forward' | 'backward' | 'none'>('none')

  const pendingTextTap = useRef<{ pointer: number; page: number; x: number; y: number } | null>(null)
  const pencilOnlyMode = useAppStore((s) => s.pencilOnlyMode)

  // Alignment snap guides (visual-only, no position snapping)
  const snapGuidesRef = useRef<SnapGuide[]>([])

  // Rubber band (marquee) selection ref
  const rubberBandRef = useRef<{ startPt: Point; currentPt: Point } | null>(null)

  const [calloutBorder, setCalloutBorder] = useState('#0F766E')
  const [calloutFill, setCalloutFill] = useState<string | undefined>()
  const editOrigin = useRef<Annotation | null>(null)

  // Tool preset callbacks
  const saveToolPreset = useCallback((name: string) => {
    const preset: ToolPreset = { id: crypto.randomUUID(), name, toolType: activeTool, color, strokeWidth, opacity, fontSize, fillColor, dashPattern }
    setToolPresets(prev => { const next = [...prev, preset]; localStorage.setItem('mt-tool-presets', JSON.stringify(next)); return next })
  }, [activeTool, color, strokeWidth, opacity, fontSize, fillColor, dashPattern, setToolPresets])

  const applyToolPreset = useCallback((preset: ToolPreset) => {
    setActiveTool(preset.toolType); setColor(preset.color); setStrokeWidth(preset.strokeWidth)
    setOpacity(preset.opacity); setFontSize(preset.fontSize); setFillColor(preset.fillColor); setDashPattern(preset.dashPattern)
  }, [setActiveTool, setColor, setStrokeWidth, setOpacity, setFontSize, setFillColor, setDashPattern])

  const deleteToolPreset = useCallback((id: string) => {
    setToolPresets(prev => { const next = prev.filter(p => p.id !== id); localStorage.setItem('mt-tool-presets', JSON.stringify(next)); return next })
  }, [setToolPresets])

  // ── Coordinate conversion (page-aware) ──────────────

  const getPointForPage = useCallback((pageNum: number, e: { clientX: number; clientY: number }): Point => {
    const refs = pageRefsMap.current.get(pageNum)
    if (!refs) return { x: 0, y: 0 }
    const canvas = refs.annCanvas
    const dims = pageDimsMap.current.get(pageNum) || { width: 0, height: 0 }
    const rect = canvas.getBoundingClientRect()
    const rs = pageRenderScaleRef.current.get(pageNum) ?? RENDER_SCALE
    return {
      x: Math.max(0, Math.min(dims.width,
        ((e.clientX - rect.left) / rect.width) * canvas.width / rs)),
      y: Math.max(0, Math.min(dims.height,
        ((e.clientY - rect.top) / rect.height) * canvas.height / rs)),
    }
  }, [])

  // ── Snap guide helpers ────────────────────────────────

  /** Compute alignment guides for a multi-select move using explicit bounds. */
  const updateSnapGuidesMulti = useCallback((
    left: number, top: number, width: number, height: number,
    excludeIds: Set<string>, altKey: boolean, pageNum?: number,
  ): void => {
    if (altKey) { snapGuidesRef.current = []; return }
    const page = pageNum ?? activePageRef.current
    const dims = pageDimsMap.current.get(page)
    if (!dims) { snapGuidesRef.current = []; return }
    const others = (annotations[page] || []).filter(a => !excludeIds.has(a.id))
    snapGuidesRef.current = computeSnapGuides(
      boundsFromRect(left, top, width, height), others, dims.width, dims.height,
    )
  }, [annotations])

  const clearSnapGuides = useCallback((): void => { snapGuidesRef.current = [] }, [])

  // ── Annotation helpers (page-aware) ────────────────

  const getAnnotation = useCallback((id: string, pageNum?: number): Annotation | undefined => {
    const page = pageNum ?? activePageRef.current
    return (annotations[page] || []).find(a => a.id === id)
  }, [annotations])

  const findTextAnnotationAt = useCallback((pt: Point, pageNum?: number): Annotation | undefined => {
    const page = pageNum ?? activePageRef.current
    const pageAnns = annotations[page] || []
    const th = 4 / zoomRef.current
    for (let i = pageAnns.length - 1; i >= 0; i--) {
      const ann = pageAnns[i]
      if (ann.type === 'text' && hitTest(pt, ann, th)) return ann
    }
    return undefined
  }, [annotations])

  const findCalloutAt = useCallback((pt: Point, pageNum?: number): Annotation | undefined => {
    const page = pageNum ?? activePageRef.current
    const pageAnns = annotations[page] || []
    const th = 4 / zoomRef.current
    for (let i = pageAnns.length - 1; i >= 0; i--) {
      const ann = pageAnns[i]
      if (ann.type === 'callout' && hitTest(pt, ann, th)) return ann
    }
    return undefined
  }, [annotations])

  const findAnnotationAt = useCallback((pt: Point, pageNum?: number): Annotation | undefined => {
    const page = pageNum ?? activePageRef.current
    const pageAnns = annotations[page] || []
    const th = 4 / zoomRef.current
    for (let i = pageAnns.length - 1; i >= 0; i--) {
      if (hitTest(pt, pageAnns[i], th)) return pageAnns[i]
    }
    return undefined
  }, [annotations])

  const findAnnotationPage = useCallback((id: string): number | null =>
    annPageMap.get(id) ?? null
  , [annPageMap])

  // ── Render helpers (page-aware) ────────────────────────

  const matchesByPage = useMemo(() => {
    const pages = new Map<number, number[]>()
    findMatches.forEach((match, index) => {
      const list = pages.get(match.pageNum)
      if (list) list.push(index)
      else pages.set(match.pageNum, [index])
    })
    return pages
  }, [findMatches])
  const paintedOverlays = useRef(new WeakSet<HTMLCanvasElement>())
  const paintOverlay = (pageNum: number, print?: { canvas: HTMLCanvasElement; scale: number }) => {
    const canvas = print?.canvas ?? pageRefsMap.current.get(pageNum)?.annCanvas
    if (!canvas || canvas.width === 0) return
    const isActive = !print && pageNum === activePageRef.current
    const mods = eraserModsRef.current
    const matches = !print && matchesByPage.get(pageNum)
    // Avoid materializing a full-resolution backing store on untouched pages.
    const hasInk = annotations[pageNum]?.length || measurements[pageNum]?.length
      || polyMeasurements[pageNum]?.length || countGroups[pageNum]?.length
      || stickyNotes[pageNum]?.length || cropRegions[pageNum] || matches
      || (isActive && (mods.added.length || snapGuidesRef.current.length))
    if (!hasInk && !paintedOverlays.current.has(canvas)) return
    const ctx = canvas.getContext('2d')!
    const rs = print?.scale ?? pageRenderScaleRef.current.get(pageNum) ?? RENDER_SCALE
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (!hasInk) {
      paintedOverlays.current.delete(canvas)
      return
    }
    paintedOverlays.current.add(canvas)
    const hiddenLayerIds = new Set(layers.filter(l => !l.visible).map(l => l.id))
    const pageAnns = (annotations[pageNum] || [])
      .filter(a => !isActive || !mods.removed.has(a.id))
      .filter(a => !a.layerId || !hiddenLayerIds.has(a.layerId))
    const eraserHovering = !print && activeTool === 'eraser' && eraserHoverIdsRef.current.size > 0
    for (const ann of pageAnns) {
      // Mobile has a separate, readable input and a live preview on the page.
      const isBeingEdited = !print && ann.id === editingTextIdRef.current && (ann.type === 'text' || ann.type === 'callout')
      // Keep the callout frame and arrows visible under the inline editor.
      if (isBeingEdited && !isMobile) {
        drawAnnotation(ctx, { ...ann, text: '' }, rs)
      } else {
        // Dim annotations under the eraser cursor
        if (eraserHovering && eraserHoverIdsRef.current.has(ann.id)) {
          ctx.save()
          ctx.globalAlpha = 0.3
        }
        drawAnnotation(ctx, ann, rs)
        if (eraserHovering && eraserHoverIdsRef.current.has(ann.id)) {
          ctx.restore()
        }
        // Render image stamp content (drawAnnotation only draws placeholder border)
        if (ann.type === 'imageStamp' && ann.imageDataUrl && ann.points.length >= 2) {
          let img = imageStampCacheRef.current.get(ann.id)
          if (!img) {
            img = new Image()
            img.src = ann.imageDataUrl
            imageStampCacheRef.current.set(ann.id, img)
            img.onload = () => redrawPage(pageNum)
          }
          if (img.complete && img.naturalWidth > 0) {
            const ix = Math.min(ann.points[0].x, ann.points[1].x) * rs
            const iy = Math.min(ann.points[0].y, ann.points[1].y) * rs
            const iw = Math.abs(ann.points[1].x - ann.points[0].x) * rs
            const ih = Math.abs(ann.points[1].y - ann.points[0].y) * rs
            ctx.save()
            ctx.globalAlpha = ann.opacity
            ctx.drawImage(img, ix, iy, iw, ih)
            ctx.restore()
          }
        }
      }
      if (!print && ann.id === selectedAnnId && !isBeingEdited) {
        // When multi-selected, draw without handles for the primary too
        drawSelectionUI(ctx, ann, rs, selectedAnnIds.size <= 1)
      } else if (!print && selectedAnnIds.size > 1 && selectedAnnIds.has(ann.id) && !isBeingEdited) {
        drawSelectionUI(ctx, ann, rs, false)
      }
    }

    // Eraser-added fragments (only on active page)
    if (isActive) {
      for (const frag of mods.added) drawAnnotation(ctx, frag, rs)
    }

    // Hover highlight
    if (!print && hoveredAnnId && hoveredAnnId !== selectedAnnId) {
      const hovAnn = pageAnns.find(a => a.id === hoveredAnnId)
      if (hovAnn) {
        const bounds = getAnnotationBounds(hovAnn)
        if (bounds) {
          ctx.save()
          ctx.strokeStyle = '#3B82F6'
          ctx.lineWidth = 1
          ctx.globalAlpha = 0.4
          ctx.setLineDash([3, 3])
          ctx.strokeRect(bounds.x * rs, bounds.y * rs, bounds.w * rs, bounds.h * rs)
          ctx.setLineDash([])
          ctx.restore()
        }
      }
    }

    // Find highlights — highlight only the matching substring, not the full word
    if (matches) {
      ctx.save()
      for (const fi of matches) {
        const fm = findMatches[fi]
        ctx.globalAlpha = fi === findIdx ? 0.7 : 0.35
        ctx.fillStyle = fi === findIdx ? '#f97316' : '#facc15'
        ctx.fillRect(fm.matchX * rs, fm.item.y * rs, fm.matchW * rs, fm.item.height * rs)
      }
      ctx.restore()
    }

    // Crop region overlay
    const cropRgn = cropRegions[pageNum]
    if (cropRgn) {
      const dims = pageDimsMap.current.get(pageNum)
      if (dims) {
        ctx.save()
        ctx.globalAlpha = 0.45
        ctx.fillStyle = '#000000'
        // Outside crop: 4 rects
        ctx.fillRect(0, 0, dims.width * rs, cropRgn.y * rs)
        ctx.fillRect(0, (cropRgn.y + cropRgn.h) * rs, dims.width * rs, (dims.height - cropRgn.y - cropRgn.h) * rs)
        ctx.fillRect(0, cropRgn.y * rs, cropRgn.x * rs, cropRgn.h * rs)
        ctx.fillRect((cropRgn.x + cropRgn.w) * rs, cropRgn.y * rs, (dims.width - cropRgn.x - cropRgn.w) * rs, cropRgn.h * rs)
        ctx.globalAlpha = 1
        ctx.strokeStyle = '#f97316'
        ctx.lineWidth = 2
        ctx.setLineDash([6, 3])
        ctx.strokeRect(cropRgn.x * rs, cropRgn.y * rs, cropRgn.w * rs, cropRgn.h * rs)
        ctx.setLineDash([])
        ctx.restore()
      }
    }

    // In-progress elements are now rendered on the active canvas via drawActiveStroke()

    // Committed measurements for this page
    const pageMeasurements = measurements[pageNum] || []
    for (const m of pageMeasurements) {
      drawMeasurement(ctx, m, rs, calibration, !print && m.id === selectedMeasureId)
    }

    drawMeasurementGroups(ctx, rs, calibration, polyMeasurements[pageNum] ?? [], countGroups[pageNum] ?? [],
      print ? null : selectedMeasureId)

    // Sticky notes
    const pageStickyNotes = stickyNotes[pageNum] || []
    for (const note of pageStickyNotes) {
      const thread = commentThreads.find(t => t.annotationId === note.id)
      if (note.minimized) {
        drawStickyNotePin(ctx, note, rs, chatBubbleTarget?.annotationId === note.id, thread)
      } else {
        drawStickyNoteExpanded(ctx, note, rs)
        drawStickyNotePin(ctx, note, rs, chatBubbleTarget?.annotationId === note.id, thread)
      }
    }

    // Alignment snap guides (visual-only, drawn on top of everything)
    if (snapGuidesRef.current.length > 0 && isActive) {
      const dims = pageDimsMap.current.get(pageNum)
      if (dims) {
        ctx.save()
        ctx.strokeStyle = 'rgba(255, 0, 255, 0.5)'
        ctx.lineWidth = 1
        ctx.setLineDash([4, 4])
        for (const guide of snapGuidesRef.current) {
          ctx.beginPath()
          if (guide.axis === 'x') {
            ctx.moveTo(guide.position * rs, 0)
            ctx.lineTo(guide.position * rs, dims.height * rs)
          } else {
            ctx.moveTo(0, guide.position * rs)
            ctx.lineTo(dims.width * rs, guide.position * rs)
          }
          ctx.stroke()
        }
        ctx.setLineDash([])
        ctx.restore()
      }
    }
  }

  const redrawPage = useStableCallback((pageNum: number) => paintOverlay(pageNum))

  const redrawAll = useCallback(() => {
    for (const pageNum of renderedPagesRef.current) {
      redrawPage(pageNum)
    }
  }, [redrawPage])

  const rememberReadablePage = useCallback((pageNum: number) => {
    const pageCount = pdfFileRef.current?.pageCount ?? pageNum
    recentReadablePagesRef.current = touchRecentPageCluster(
      recentReadablePagesRef.current,
      pageNum,
      pageCount,
      RECENT_READABLE_PAGE_NEIGHBOR_RADIUS,
      RECENT_READABLE_PAGE_KEEP_LIMIT,
    )
  }, [pdfFileRef])

  const shouldReleaseTileWhenInactive = useCallback((pageNum: number, tile: PageTile) => {
    return shouldReleaseInactiveTile({
      pageNum,
      recentReadablePages: new Set(recentReadablePagesRef.current),
      rendered: tile.rendered,
      rendering: tile.rendering,
      queued: tile.queued,
    })
  }, [])

  const releasePageResources = useCallback((pageNum: number) => {
    const refs = pageRefsMap.current.get(pageNum)

    const activeGrid = pageTileGridsRef.current.get(pageNum)
    if (activeGrid) {
      teardownTileGrid(activeGrid)
      pageTileGridsRef.current.delete(pageNum)
    }

    const pendingGrid = pendingOldTileGridsRef.current.get(pageNum)
    if (pendingGrid) {
      teardownTileGrid(pendingGrid)
      pendingOldTileGridsRef.current.delete(pageNum)
    }

    if (refs) {
      cancelCanvasRender(refs.pdfCanvas)
      collapseCanvasForRelease(refs.pdfCanvas)
      collapseCanvasForRelease(refs.annCanvas)
      collapseCanvasForRelease(refs.activeCanvas)
    }

    activeCtxCacheRef.current.delete(pageNum)
    pageRenderScaleRef.current.delete(pageNum)
    renderedPagesRef.current.delete(pageNum)
  }, [])

  const readPageBounds = useCallback((page: number) =>
    pageRefsMap.current.get(page)!.container.getBoundingClientRect(), [])

  const getProtectedPageWindow = useCallback(() => {
    const scrollEl = scrollRef.current
    if (!scrollEl) return new Set<number>()
    const viewport = scrollEl.getBoundingClientRect()
    return pagesInWindow(pageRefsMap.current.size, readPageBounds,
      viewport.top - PAGE_RENDER_ROOT_MARGIN_PX, viewport.bottom + PAGE_RENDER_ROOT_MARGIN_PX)
  }, [readPageBounds])

  const cleanupDistantPageResources = useCallback((centerPage: number) => {
    if (!pdfFile) return
    const protectedPages = getProtectedPageWindow()
    for (const pageNum of recentReadablePagesRef.current) {
      if (pageNum >= 1 && pageNum <= pdfFile.pageCount) protectedPages.add(pageNum)
    }
    if (isDrawingRef.current || editingTextIdRef.current) {
      protectedPages.add(activePageRef.current)
    }
    const pagesToRelease = getPagesToRelease({
      renderedPages: renderedPagesRef.current,
      activePage: centerPage,
      pageCount: pdfFile.pageCount,
      radius: PAGE_RESOURCE_KEEP_RADIUS,
      protectedPages,
    })
    for (const pageNum of pagesToRelease) {
      releasePageResources(pageNum)
    }
  }, [pdfFile, getProtectedPageWindow, releasePageResources])

  const enforceTileCanvasBudget = useCallback((centerPage: number) => {
    let bytesInUse = 0
    for (const grid of pageTileGridsRef.current.values()) {
      for (const tile of grid.tiles) bytesInUse += getTileCanvasBytes(tile)
    }
    if (bytesInUse <= TILE_CANVAS_BUDGET_BYTES) return
    const tileById = new Map<string, PageTile>()
    const items: TileBudgetItem[] = []

    for (const [pageNum, grid] of pageTileGridsRef.current) {
      for (const tile of grid.tiles) {
        const id = `${pageNum}:${tile.row}:${tile.col}`
        const bytes = getTileCanvasBytes(tile)
        tileById.set(id, tile)
        items.push({
          id,
          pageNum,
          bytes,
          inRenderWindow: tile.inRenderWindow,
          lastTouchedAt: tile.lastTouchedAt,
        })
      }
    }

    const releases = getTileItemsToReleaseForBudget({
      items,
      activePage: centerPage,
      maxBytes: TILE_CANVAS_BUDGET_BYTES,
    })
    for (const id of releases) {
      const tile = tileById.get(id)
      if (tile) releaseTile(tile)
    }
  }, [])

  const pumpTileRenderQueue = useCallback(() => {
    if (activeScrollRenderPauseRef.current || pinchActiveRef.current) return

    while (
      activeTileRenderCountRef.current < MAX_CONCURRENT_TILE_RENDERS
      && tileRenderQueueRef.current.length > 0
    ) {
      const item = tileRenderQueueRef.current.shift()
      if (!item) return
      activeTileRenderCountRef.current++
      void item.job().finally(() => {
        activeTileRenderCountRef.current = Math.max(0, activeTileRenderCountRef.current - 1)
        pumpTileRenderQueue()
      })
    }
  }, [])

  const enqueueTileRender = useCallback((job: () => Promise<void>, priority: number) => {
    insertTileRenderJob(tileRenderQueueRef.current, {
      job,
      priority,
      sequence: tileRenderSequenceRef.current++,
    })
    pumpTileRenderQueue()
  }, [pumpTileRenderQueue])

  const scheduleResourceCleanup = useCallback((centerPage: number) => {
    pendingResourceCleanupCenterRef.current = centerPage
    if (resourceCleanupTimerRef.current !== null) return

    resourceCleanupTimerRef.current = window.setTimeout(() => {
      resourceCleanupTimerRef.current = null
      const latestCenter = pendingResourceCleanupCenterRef.current ?? centerPage
      pendingResourceCleanupCenterRef.current = null
      cleanupDistantPageResources(latestCenter)
      enforceTileCanvasBudget(latestCenter)
    }, PAGE_RESOURCE_CLEANUP_DELAY_MS)
  }, [cleanupDistantPageResources, enforceTileCanvasBudget])

  const schedulePageProxyPrefetch = useCallback((
    centerPage: number,
    scrollDirection: 'forward' | 'backward' | 'none',
  ) => {
    if (!pdfFile) return
    if (pageProxyPrefetchTimerRef.current !== null) {
      window.clearTimeout(pageProxyPrefetchTimerRef.current)
    }

    pageProxyPrefetchTimerRef.current = window.setTimeout(() => {
      pageProxyPrefetchTimerRef.current = null
      const pages = getPagesToPrefetchAround({
        activePage: centerPage,
        pageCount: pdfFile.pageCount,
        scrollDirection,
        aheadCount: PAGE_PROXY_PREFETCH_AHEAD_COUNT,
        behindCount: PAGE_PROXY_PREFETCH_BEHIND_COUNT,
      })
      if (pages.length === 0) return
      void prefetchPDFPages(pdfFile, pages).catch(() => {})
    }, PAGE_PROXY_PREFETCH_DELAY_MS)
  }, [pdfFile])

  useEffect(() => {
    return () => {
      if (resourceCleanupTimerRef.current !== null) {
        window.clearTimeout(resourceCleanupTimerRef.current)
      }
      if (scrollRenderIdleTimerRef.current !== null) {
        window.clearTimeout(scrollRenderIdleTimerRef.current)
      }
      if (pageProxyPrefetchTimerRef.current !== null) {
        window.clearTimeout(pageProxyPrefetchTimerRef.current)
      }
      activeScrollRenderPauseRef.current = false
      scrollRenderIdleTimerRef.current = null
      pageProxyPrefetchTimerRef.current = null
      pendingResourceCleanupCenterRef.current = null
      tileRenderQueueRef.current = []
    }
  }, [])

  // ── Active canvas helpers (iPad perf overhaul) ──────

  const getActiveCtx = useCallback((pageNum: number): CanvasRenderingContext2D | null => {
    const cached = activeCtxCacheRef.current.get(pageNum)
    if (cached) return cached
    const refs = pageRefsMap.current.get(pageNum)
    if (!refs?.activeCanvas) return null
    const ctx = refs.activeCanvas.getContext('2d', { desynchronized: true })
    if (ctx) activeCtxCacheRef.current.set(pageNum, ctx)
    return ctx
  }, [])

  const drawActiveStroke = useCallback((pageNum: number) => {
    const refs = pageRefsMap.current.get(pageNum)
    if (!refs?.activeCanvas) return
    const actCtx = getActiveCtx(pageNum)
    if (!actCtx) return
    const rs = pageRenderScaleRef.current.get(pageNum) ?? RENDER_SCALE
    actCtx.clearRect(0, 0, refs.activeCanvas.width, refs.activeCanvas.height)

    // In-progress stroke
    if (isDrawingRef.current && activeTool !== 'select' && activeTool !== 'eraser' && activeTool !== 'text' && activeTool !== 'callout' && activeTool !== 'cloud' && activeTool !== 'polygon' && activeTool !== 'measure' && activeTool !== 'textHighlight' && activeTool !== 'textStrikethrough' && activeTool !== 'ocrRegion') {
      const pts = currentPtsRef.current
      if (pts.length > 0) {
        if (activeTool === 'highlighter' || activeTool === 'pencil') {
          actCtx.save()
          actCtx.strokeStyle = actCtx.fillStyle = color
          actCtx.globalAlpha = activeTool === 'highlighter' ? 0.4 : opacity / 100
          drawInk(actCtx, pts, currentPressureRef.current, rs, strokeWidth, activeTool === 'highlighter')
          actCtx.restore()
        } else {
          const inProgress: Annotation = {
            id: '_progress', type: activeTool as Annotation['type'],
            points: pts, color, fontSize,
            strokeWidth: strokeWidth,
            opacity: opacity / 100,
            ...(fillColor && (activeTool === 'rectangle' || activeTool === 'circle') ? { fillColor } : {}),
            ...(cornerRadius > 0 && activeTool === 'rectangle' ? { cornerRadius } : {}),
            ...(dashPattern !== 'solid' ? { dashPattern } : {}),
            ...(arrowStart && activeTool === 'arrow' ? { arrowStart: true } : {}),
          }
          drawAnnotation(actCtx, inProgress, rs)
        }
      }
    }

    // Text highlight preview
    if (activeTool === 'textHighlight' && textHighlightPreviewRectsRef.current.length > 0) {
      actCtx.save()
      actCtx.globalAlpha = 0.4
      actCtx.globalCompositeOperation = 'multiply'
      actCtx.fillStyle = color
      for (const r of textHighlightPreviewRectsRef.current) {
        actCtx.fillRect(r.x * rs, r.y * rs, r.w * rs, r.h * rs)
      }
      actCtx.restore()
    }

    // Text strikethrough preview
    if (activeTool === 'textStrikethrough' && textHighlightPreviewRectsRef.current.length > 0) {
      actCtx.save()
      actCtx.globalAlpha = 1
      actCtx.strokeStyle = color
      actCtx.lineWidth = Math.max(1, 2 * rs)
      actCtx.beginPath()
      for (const r of textHighlightPreviewRectsRef.current) {
        const midY = (r.y + r.h / 2) * rs
        actCtx.moveTo(r.x * rs, midY)
        actCtx.lineTo((r.x + r.w) * rs, midY)
      }
      actCtx.stroke()
      actCtx.restore()
    }

    // Select tool: text selection highlight
    {
      const selectRects = selectTextRectsRef.current.length > 0
        ? selectTextRectsRef.current
        : selectTextToolbar?.rects ?? []
      if (selectRects.length > 0) {
        actCtx.save()
        actCtx.globalAlpha = 0.3
        actCtx.fillStyle = '#3B82F6'
        for (const r of selectRects) {
          actCtx.fillRect(r.x * rs, r.y * rs, r.w * rs, r.h * rs)
        }
        actCtx.restore()
      }
    }

    // Cloud polygon vertex placement preview
    if ((activeTool === 'cloud' || activeTool === 'polygon') && currentPtsRef.current.length > 0) {
      const cpts = currentPtsRef.current
      const preview = cloudPreviewRef.current
      const scale = rs
      const arcSize = 20 * scale

      actCtx.save()
      actCtx.strokeStyle = color
      actCtx.lineWidth = strokeWidth * scale
      actCtx.globalAlpha = opacity / 100

      if (cpts.length >= 2) {
        actCtx.beginPath()
        actCtx.moveTo(cpts[0].x * scale, cpts[0].y * scale)
        for (let i = 0; i < cpts.length - 1; i++) {
          drawCloudEdge(actCtx, cpts[i].x * scale, cpts[i].y * scale, cpts[i + 1].x * scale, cpts[i + 1].y * scale, arcSize)
        }
        actCtx.stroke()
      }

      if (preview) {
        actCtx.globalAlpha = (opacity / 100) * 0.5
        actCtx.beginPath()
        actCtx.moveTo(cpts[cpts.length - 1].x * scale, cpts[cpts.length - 1].y * scale)
        drawCloudEdge(actCtx, cpts[cpts.length - 1].x * scale, cpts[cpts.length - 1].y * scale, preview.x * scale, preview.y * scale, arcSize)
        actCtx.stroke()

        if (cpts.length >= 2) {
          actCtx.setLineDash([4, 3])
          actCtx.beginPath()
          actCtx.moveTo(preview.x * scale, preview.y * scale)
          drawCloudEdge(actCtx, preview.x * scale, preview.y * scale, cpts[0].x * scale, cpts[0].y * scale, arcSize)
          actCtx.stroke()
          actCtx.setLineDash([])
        }
      }

      actCtx.globalAlpha = 1
      actCtx.fillStyle = '#3B82F6'
      for (const p of cpts) {
        actCtx.beginPath()
        actCtx.arc(p.x * scale, p.y * scale, 4, 0, Math.PI * 2)
        actCtx.fill()
      }

      // Snap indicator: highlight first vertex when cursor is near it
      if (preview && cpts.length >= 3) {
        const snapDist = Math.hypot(preview.x - cpts[0].x, preview.y - cpts[0].y)
        if (snapDist < 15 / zoomRef.current) {
          actCtx.strokeStyle = '#22C55E'
          actCtx.lineWidth = 2
          actCtx.beginPath()
          actCtx.arc(cpts[0].x * scale, cpts[0].y * scale, 8, 0, Math.PI * 2)
          actCtx.stroke()
        }
      }

      actCtx.setLineDash([])
      actCtx.restore()
    }

    if (isDrawingRef.current && TEXT_TYPES.has(activeTool) && currentPtsRef.current.length >= 2) {
      const [a, b] = currentPtsRef.current
      const dims = pageDimsMap.current.get(pageNum)
      if (dims) {
        const { points: [p], width, height } = placeTextBox(a, b, dims)
        actCtx.save()
        actCtx.strokeStyle = '#0d9488'
        actCtx.fillStyle = 'rgba(20,184,166,0.08)'
        actCtx.lineWidth = 1.5 * rs / zoomRef.current
        actCtx.setLineDash([5 * rs / zoomRef.current, 3 * rs / zoomRef.current])
        actCtx.fillRect(p.x * rs, p.y * rs, width * rs, height * rs)
        actCtx.strokeRect(p.x * rs, p.y * rs, width * rs, height * rs)
        actCtx.restore()
      }
    }

    // In-progress measurement preview (distance mode)
    if (activeTool === 'measure' && measureMode === 'distance' && measureStartRef.current && measurePreviewRef.current) {
      const preview: Measurement = {
        id: '_measure_preview',
        startPt: measureStartRef.current,
        endPt: measurePreviewRef.current,
        page: pageNum,
      }
      drawMeasurement(actCtx, preview, rs, calibration, false)
    }
    // In-progress polylength preview
    if (activeTool === 'measure' && measureMode === 'polylength' && polyPointsRef.current.length > 0) {
      const pts = [...polyPointsRef.current]
      if (polyPreviewRef.current) pts.push(polyPreviewRef.current)
      drawPolylength(actCtx, pts, rs, calibration, false)
    }
    // In-progress area preview
    if (activeTool === 'measure' && measureMode === 'area' && polyPointsRef.current.length > 0) {
      const pts = [...polyPointsRef.current]
      if (polyPreviewRef.current) pts.push(polyPreviewRef.current)
      drawAreaPolygon(actCtx, pts, rs, calibration, false, false)
    }
    // In-progress angle preview
    if (activeTool === 'measure' && measureMode === 'angle' && polyPointsRef.current.length > 0) {
      const pts = [...polyPointsRef.current]
      if (polyPreviewRef.current) pts.push(polyPreviewRef.current)
      drawAngleMeasurement(actCtx, pts, rs, false)
    }

    // Edge snap visual indicator (teal dot at snap point during measurement preview)
    if (activeTool === 'measure' && measureSnapActiveRef.current) {
      const sp = measureSnapActiveRef.current
      actCtx.save()
      actCtx.beginPath()
      actCtx.arc(sp.x * rs, sp.y * rs, 4, 0, Math.PI * 2)
      actCtx.fillStyle = 'rgba(34, 211, 238, 0.8)'
      actCtx.fill()
      actCtx.strokeStyle = 'white'
      actCtx.lineWidth = 1.2
      actCtx.stroke()
      actCtx.restore()
    }

    // OCR Region in-progress preview
    if (activeTool === 'ocrRegion' && ocrRegionPreviewRef.current) {
      const r = ocrRegionPreviewRef.current
      actCtx.save()
      actCtx.strokeStyle = '#3B82F6'
      actCtx.lineWidth = 2
      actCtx.setLineDash([6, 3])
      actCtx.globalAlpha = 0.8
      actCtx.strokeRect(r.x * rs, r.y * rs, r.w * rs, r.h * rs)
      actCtx.fillStyle = '#3B82F6'
      actCtx.globalAlpha = 0.08
      actCtx.fillRect(r.x * rs, r.y * rs, r.w * rs, r.h * rs)
      actCtx.setLineDash([])
      actCtx.restore()
    }

    // Crop in-progress preview
    if (activeTool === 'crop' && cropDrawRef.current && currentPtsRef.current.length >= 2) {
      const cpts = currentPtsRef.current
      const cx = Math.min(cpts[0].x, cpts[1].x)
      const cy = Math.min(cpts[0].y, cpts[1].y)
      const cw = Math.abs(cpts[1].x - cpts[0].x)
      const ch = Math.abs(cpts[1].y - cpts[0].y)
      actCtx.save()
      actCtx.strokeStyle = '#f97316'
      actCtx.lineWidth = 2
      actCtx.setLineDash([6, 3])
      actCtx.globalAlpha = 0.8
      actCtx.strokeRect(cx * rs, cy * rs, cw * rs, ch * rs)
      actCtx.setLineDash([])
      actCtx.restore()
    }

    // Rubber band (marquee) selection rectangle
    if (rubberBandRef.current && pageNum === activePageRef.current) {
      const rb = rubberBandRef.current
      const x = Math.min(rb.startPt.x, rb.currentPt.x) * rs
      const y = Math.min(rb.startPt.y, rb.currentPt.y) * rs
      const w = Math.abs(rb.currentPt.x - rb.startPt.x) * rs
      const h = Math.abs(rb.currentPt.y - rb.startPt.y) * rs
      if (w > 1 || h > 1) {
        actCtx.save()
        actCtx.strokeStyle = 'rgba(34, 211, 238, 0.6)'
        actCtx.fillStyle = 'rgba(34, 211, 238, 0.08)'
        actCtx.lineWidth = 1
        actCtx.setLineDash([4, 4])
        actCtx.strokeRect(x, y, w, h)
        actCtx.fillRect(x, y, w, h)
        actCtx.setLineDash([])
        actCtx.restore()
      }
    }
  }, [getActiveCtx, activeTool, color, strokeWidth, opacity, fontSize, fillColor, cornerRadius, dashPattern, arrowStart, selectedAnnId, getAnnotation, selectTextToolbar, measureMode, calibration])

  // ── rAF batching ──────────────────────────────────────

  const renderLoop = useCallback(() => {
    rafRunningRef.current = false
    const ap = activePageRef.current
    if (activeTool === 'eraser') redrawPage(ap)
    else drawActiveStroke(ap)
  }, [activeTool, drawActiveStroke, redrawPage])

  const scheduleRender = useCallback(() => {
    if (!rafRunningRef.current) {
      rafRunningRef.current = true
      rafIdRef.current = requestAnimationFrame(renderLoop)
    }
  }, [renderLoop])

  // ── History management ───────────────────────────────

  const pushHistory = useCallback((next: PageAnnotations) => {
    const h = historyRef.current.slice(0, historyIdxRef.current + 1)
    // Edits replace the affected page and annotation. Share immutable
    // snapshots so a single edit never copies unrelated ink or images.
    h.push(next)
    if (h.length > MAX_HISTORY) h.shift()
    historyRef.current = h
    historyIdxRef.current = h.length - 1
    forceRender(v => v + 1)
  }, [])

  const commitAnnotation = useCallback((ann: Annotation, pageNum?: number) => {
    // Compute next from current annotations state (not functional updater) so that
    // pushHistory can be called OUTSIDE setAnnotations. React StrictMode double-invokes
    // state updaters — calling pushHistory inside would push twice and corrupt undo history.
    const page = pageNum ?? activePageRef.current
    const next = { ...annotations, [page]: [...(annotations[page] || []), ann] }
    setAnnotations(next)
    pushHistory(next)
  }, [annotations, pushHistory])

  const updateAnnotation = useCallback((id: string, update: Partial<Annotation>, pageNum?: number) => {
    const page = pageNum ?? activePageRef.current
    const dims = pageDimsMap.current.get(page)
    const editing = id === editingTextIdRef.current
    const next = {
      ...annotations,
      [page]: (annotations[page] || []).map(a => {
        if (a.id !== id) return a
        const changed = { ...a, ...update }
        if (!dims || !TEXT_TYPES.has(a.type) || update.points || update.arrows) return changed
        return fitTextBox(changed, dims, editing ? editOrigin.current?.height : a.height)
      }),
    }
    setAnnotations(next)
    if (!editing) pushHistory(next)
  }, [annotations, pushHistory])

  // Updates an annotation without adding a history step — used for transient
  // changes during editing (e.g. auto-grow height) that should not be undoable.
  const updateAnnotationSilent = useCallback((id: string, update: Partial<Annotation>, pageNum?: number) => {
    const page = pageNum ?? activePageRef.current
    setAnnotations(prev => ({
      ...prev,
      [page]: (prev[page] || []).map(a => a.id === id ? { ...a, ...update } : a),
    }))
  }, [])

  const removeAnnotation = useCallback((id: string, pageNum?: number) => {
    // Same rationale as commitAnnotation: pushHistory outside to avoid StrictMode double-invoke.
    const page = pageNum ?? activePageRef.current
    const next = { ...annotations, [page]: (annotations[page] || []).filter(a => a.id !== id) }
    setAnnotations(next)
    pushHistory(next)
  }, [annotations, pushHistory])

  const undo = useCallback(() => {
    if (historyIdxRef.current <= 0) return
    historyIdxRef.current--
    setAnnotations(historyRef.current[historyIdxRef.current])
    forceRender(v => v + 1)
    setSelectedAnnId(null)
    setSelectedAnnIds(new Set())
    setEditingTextId(null)
    editingTextIdRef.current = null
    addToast({ type: 'info', message: 'Undone', duration: 1000 })
  }, [addToast])

  const redo = useCallback(() => {
    if (historyIdxRef.current >= historyRef.current.length - 1) return
    historyIdxRef.current++
    setAnnotations(historyRef.current[historyIdxRef.current])
    forceRender(v => v + 1)
    setSelectedAnnId(null)
    setSelectedAnnIds(new Set())
    setEditingTextId(null)
    editingTextIdRef.current = null
    addToast({ type: 'info', message: 'Redone', duration: 1000 })
  }, [addToast])

  // ── Alignment & distribution ────────────────────────

  const handleAlign = useCallback((alignment: AlignmentType) => {
    if (selectedAnnIds.size < 2) return
    if (alignment === 'distributeH' || alignment === 'distributeV') {
      if (selectedAnnIds.size < 3) return
    }
    // Push current state to history before mutating
    const page = activePageRef.current
    const next = alignAnnotations(selectedAnnIds, annotations, page, alignment)
    setAnnotations(next)
    pushHistory(next)
  }, [selectedAnnIds, annotations, pushHistory, redrawAll])

  // ── Text editing ─────────────────────────────────────

  const commitTextEditing = useCallback((preserveSelection = true) => {
    const id = editingTextIdRef.current
    if (!id) return
    const page = findAnnotationPage(id)
    const ann = page && getAnnotation(id, page)
    const before = editOrigin.current
    editingTextIdRef.current = null
    editOrigin.current = null
    setEditingTextId(null)
    if (ann && page) {
      if (!ann.text?.trim()) {
        const next = { ...annotations, [page]: annotations[page].filter(a => a.id !== id) }
        setAnnotations(next)
        if (before?.text) pushHistory(next)
        setSelectedAnnId(null)
      } else if (before !== ann) {
        if (ann.height && textLayout(ann).height > ann.height + 1) {
          addToast({ type: 'warning', message: 'Some text extends past the page. Widen the box or reduce the font size before exporting.' })
        }
        // Keep typing, reflow, formatting and arrow changes in one undo step.
        pushHistory(annotations)
      }
    }
    if (!preserveSelection) setSelectedAnnId(null)
  }, [annotations, findAnnotationPage, getAnnotation, pushHistory, addToast])

  const navigateToPage = useCallback((page: number | ((p: number) => number)) => {
    if (editingTextId) commitTextEditing(false)
    const target = typeof page === 'function' ? page(currentPageRef.current) : page
    const clamped = Math.max(1, Math.min(pdfFileRef.current?.pageCount || 1, target))
    const refs = pageRefsMap.current.get(clamped)
    if (refs) {
      refs.container.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
    setCurrentPage(clamped)
  }, [editingTextId, commitTextEditing])

  const enterEditMode = useCallback((annId: string) => {
    const page = findAnnotationPage(annId)
    if (!page) return
    const ann = getAnnotation(annId, page)
    if (!ann || !TEXT_TYPES.has(ann.type)) return
    activePageRef.current = page
    editOrigin.current = ann
    setEditingTextId(annId)
    editingTextIdRef.current = annId
    setSelectedAnnId(annId)
    setSelectedArrowIdx(null)
    setFontFamily(ann.fontFamily || 'Arial')
    setFontSize(ann.fontSize || DEFAULT_FONT_SIZE)
    setColor(ann.color)
    setOpacity(Math.round(ann.opacity * 100))
    if (ann.type === 'callout') {
      setCalloutBorder(ann.borderColor ?? ann.color)
      setCalloutFill(ann.backgroundColor)
    }
    setBold(ann.bold || false)
    setItalic(ann.italic || false)
    setUnderline(ann.underline || false)
    setStrikethrough(ann.strikethrough || false)
    if (ann.type === 'text') setTextBgColor(ann.backgroundColor || null)
    setLineSpacing(ann.lineHeight || 1.3)
    setTextAlign(ann.textAlign || 'left')
    setSuperscript(ann.superscript || false)
    setSubscript(ann.subscript || false)
    setListType(ann.listType || 'none')
  }, [getAnnotation, findAnnotationPage])

  const refocusText = useCallback(() => {
    textareaRef.current?.focus({ preventScroll: true })
  }, [])

  // Keep controls inside the edit session. Commit before other controls
  // execute, including switching tools, exporting and navigating pages.
  useEffect(() => {
    if (!editingTextId) return
    const outside = (e: PointerEvent) => {
      const el = e.target as Element
      if (el.closest('[data-text-controls], .active-canvas')) return
      commitTextEditing()
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [editingTextId, commitTextEditing])

  // ── Fit to window ──────────────────────────────────

  const fitToWindow = useCallback(() => {
    if (!scrollRef.current || maxCanvasWidthRef.current === 0) return
    const el = scrollRef.current
    const containerW = el.clientWidth - 48
    const containerH = el.clientHeight - 48
    // Fit to width, but also cap by height so the whole first page fits in view.
    // On very wide monitors this prevents extreme zoom-in (e.g. 250%) when fitting a
    // narrow page to the full container width.
    const scaleW = containerW / maxCanvasWidthRef.current
    const firstDims = pageDimsMap.current.get(1)
    const scaleH = firstDims && containerH > 0 ? containerH / firstDims.height : scaleW
    const newZoom = Math.round(Math.max(0.25, Math.min(4.0, Math.min(scaleW, scaleH))) * 100) / 100
    setZoom(newZoom)
    requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = 0
        scrollRef.current.scrollLeft = 0
      }
    })
  }, [])

  // ── Rotation ─────────────────────────────────────────

  const rotatePage = useCallback((delta: number) => {
    const page = activePageRef.current
    const oldRot = pageRotations[page] || 0
    const newRot = ((oldRot + delta) % 360 + 360) % 360
    if (oldRot === newRot) return

    // Compute original (0° rotation) page dimensions from pageDimsMap
    const dims = pageDimsMap.current.get(page) || { width: 0, height: 0 }
    const origW = (oldRot === 90 || oldRot === 270) ? dims.height : dims.width
    const origH = (oldRot === 90 || oldRot === 270) ? dims.width : dims.height

    const tp = (p: Point) => rotatePoint(p, oldRot, newRot, origW, origH)
    // Transform annotations on this page to new rotation space
    const pageAnns = annotations[page]
    if (pageAnns && pageAnns.length > 0) {
      const transformed = pageAnns.map(ann => {
        const isTextType = ann.type === 'text' || ann.type === 'callout'
        const newPoints = ann.points.map(tp)
        let newWidth = ann.width
        let newHeight = ann.height
        // For text/callout: keep original dimensions, accumulate rotation angle
        // The text content will be rendered rotated via canvas transform
        if (isTextType && ann.width !== undefined && ann.height !== undefined) {
          // Transform the center point to the new position
          const cx = ann.points[0].x + ann.width / 2
          const cy = ann.points[0].y + ann.height / 2
          const newCenter = tp({ x: cx, y: cy })
          newPoints[0] = { x: newCenter.x - ann.width / 2, y: newCenter.y - ann.height / 2 }
          // Keep original width/height, accumulate rotation
          newWidth = ann.width
          newHeight = ann.height
          const prevRotation = ann.rotation || 0
          return {
            ...ann, points: newPoints,
            width: newWidth, height: newHeight,
            rotation: ((prevRotation + delta) % 360 + 360) % 360,
            ...(ann.arrows ? { arrows: ann.arrows.map(tp) } : {}),
          }
        }
        // For non-text annotations: transform bounding box corners (existing behavior)
        if (ann.width !== undefined && ann.height !== undefined) {
          const tl = ann.points[0]
          const br = { x: tl.x + ann.width, y: tl.y + ann.height }
          const ttl = tp(tl)
          const tbr = tp(br)
          newPoints[0] = { x: Math.min(ttl.x, tbr.x), y: Math.min(ttl.y, tbr.y) }
          newWidth = Math.abs(tbr.x - ttl.x)
          newHeight = Math.abs(tbr.y - ttl.y)
        }
        const newRects = ann.rects?.map(r => {
          const rtl = tp({ x: r.x, y: r.y })
          const rbr = tp({ x: r.x + r.w, y: r.y + r.h })
          return { x: Math.min(rtl.x, rbr.x), y: Math.min(rtl.y, rbr.y), w: Math.abs(rbr.x - rtl.x), h: Math.abs(rbr.y - rtl.y) }
        })
        const newArrows = ann.arrows?.map(tp)
        return {
          ...ann, points: newPoints,
          ...(newWidth !== undefined ? { width: newWidth } : {}),
          ...(newHeight !== undefined ? { height: newHeight } : {}),
          ...(newRects ? { rects: newRects } : {}),
          ...(newArrows ? { arrows: newArrows } : {}),
        }
      })
      setAnnotations(prev => ({ ...prev, [page]: transformed }))
    }

    // Transform measurements on this page
    const pageMeas = measurements[page]
    if (pageMeas && pageMeas.length > 0) {
      setMeasurements(prev => ({
        ...prev,
        [page]: pageMeas.map(m => ({ ...m, startPt: tp(m.startPt), endPt: tp(m.endPt) })),
      }))
    }

    setPolyMeasurements(prev => !prev[page]?.length ? prev : {
      ...prev, [page]: prev[page].map(m => ({ ...m, points: m.points.map(tp) })),
    })
    setCountGroups(prev => !prev[page]?.length ? prev : {
      ...prev, [page]: prev[page].map(group => ({ ...group, points: group.points.map(tp) })),
    })
    setStickyNotes(prev => !prev[page]?.length ? prev : {
      ...prev, [page]: prev[page].map(note => ({ ...note, point: tp(note.point) })),
    })
    setCropRegions(prev => {
      const region = prev[page]
      if (!region) return prev
      const a = tp(region), b = tp({ x: region.x + region.w, y: region.y + region.h })
      return { ...prev, [page]: {
        x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y),
      } }
    })

    // Clear text selection and in-progress state
    setSelectTextToolbar(null)
    selectTextStartRef.current = null
    selectTextRectsRef.current = []
    setSelectedAnnId(null)
    setSelectedMeasureId(null)

    setPageRotations(prev => ({ ...prev, [page]: newRot }))
    // Clear thumbnails for this page since it changed
    setThumbnails(prev => {
      const next = { ...prev }
      delete next[page]
      return next
    })
    loadingThumbs.current.delete(page)
    // Mark page as not rendered so it gets re-rendered with new rotation
    renderedPagesRef.current.delete(page)
    pageRenderScaleRef.current.delete(page)
    // A quarter turn swaps the two known dimensions, even for mixed-size PDFs.
    const sideways = newRot === 90 || newRot === 270
    pageDimsMap.current.set(page, { width: sideways ? origH : origW, height: sideways ? origW : origH })
    let maxWidth = 0
    for (const d of pageDimsMap.current.values()) maxWidth = Math.max(maxWidth, d.width)
    maxCanvasWidthRef.current = maxWidth
    setDimsReady(v => v + 1)
  }, [pageRotations, annotations, measurements, pdfFile])

  // ── PDF loading ──────────────────────────────────────

  const loadIdRef = useRef(0)
  const [loadingFile, setLoadingFile] = useState(false)
  useEffect(() => () => {
    ++loadIdRef.current
    ocrAbortRef.current?.abort()
    cancelAnimationFrame(rafIdRef.current)
    for (const grid of pageTileGridsRef.current.values()) teardownTileGrid(grid)
    for (const grid of pendingOldTileGridsRef.current.values()) teardownTileGrid(grid)
    for (const refs of pageRefsMap.current.values()) cancelCanvasRender(refs.pdfCanvas)
    if (pdfFileRef.current) removePDFFromCache(pdfFileRef.current.id)
  }, [])

  const handleFiles = useCallback(async (files: File[]) => {
    const file = files[0]
    if (!file) return
    // Warn if there are unsaved annotations
    if (Object.values(annotations).some(a => a.length > 0)) {
      if (!confirm('You have unsaved annotations. Load a new PDF and discard them?')) return
    }
    const loadId = ++loadIdRef.current
    setLoadError(null)
    setLoadingFile(true)
    let pendingId: string | undefined
    try {
      let pdf = await loadPDFFile(file)
      pendingId = pdf.id
      let doc = await getPDFDocument(pdf)
      // PDF.js already parsed the Info dictionary. Ordinary PDFs need no
      // second file read or pdf-lib parse to check for a review payload.
      const [hash, embedded] = await Promise.all([
        computeFileHash(file),
        doc.getMetadata().then(({ info }) => readReviewData(info)).catch(() => null),
      ])
      if (loadId !== loadIdRef.current) return
      if (embedded?.separateAppearance) {
        const base = await removeReviewAppearance(file, embedded)
        removePDFFromCache(pdf.id)
        pdf = await loadPDFFile(base)
        pendingId = pdf.id
        doc = await getPDFDocument(pdf)
      }
      const saved = embedded ? null : loadSession()
      const session = saved && saved.file.fileName === file.name && saved.file.fileSize === file.size
        && (!saved.fileHash || saved.fileHash === hash) ? saved : null
      const restoredRotations = embedded?.pageRotations ?? session?.pageRotations
      const dims = await getAllPageDimensions(pdf, 1, restoredRotations)
      if (loadId !== loadIdRef.current) return
      pendingId = undefined
      setPdfFile({ ...pdf, size: file.size })
      setCurrentPage(1)
      setAnnotations({})
      historyRef.current = [{}]
      historyIdxRef.current = 0
      setZoom(1.0)
      setThumbnails({})
      loadingThumbs.current.clear()
      setSelectedThumbPage(null)
      // Store absolute orientations so native PDF rotation is applied once.
      const orientations: Record<number, number> = {}
      for (const [page, dim] of dims) {
        if (dim.rotation || restoredRotations?.[page] === 0) orientations[page] = dim.rotation
      }
      setPageRotations(orientations)
      setSelectedAnnId(null)
      setEditingTextId(null)
      setMeasurements({})
      setPolyMeasurements({})
      setCountGroups({})
      setCommentThreads([])
      setStickyNotes({})
      setCropRegions({})
      setCalibration({ pixelsPerUnit: null, unit: 'in' })
      setSelectedMeasureId(null)
      measureStartRef.current = null
      measurePreviewRef.current = null
      textItemsCacheRef.current = {}
      ocrPagesRef.current = new Set()
      ocrAbortRef.current?.abort()
      setOcrScanning(false)
      selectTextStartRef.current = null
      selectTextRectsRef.current = []
      setSelectTextToolbar(null)
      initialFitDoneRef.current = false
      // Clear multi-page refs
      // Tear down any tile grids left over from the previous document.
      for (const grid of pageTileGridsRef.current.values()) teardownTileGrid(grid)
      pageTileGridsRef.current.clear()
      pageRefsMap.current.clear()
      renderedPagesRef.current.clear()
      pageRenderScaleRef.current.clear()
      tileRenderQueueRef.current = []
      recentReadablePagesRef.current = []
      if (scrollRenderIdleTimerRef.current !== null) {
        window.clearTimeout(scrollRenderIdleTimerRef.current)
        scrollRenderIdleTimerRef.current = null
      }
      if (pageProxyPrefetchTimerRef.current !== null) {
        window.clearTimeout(pageProxyPrefetchTimerRef.current)
        pageProxyPrefetchTimerRef.current = null
      }
      activeScrollRenderPauseRef.current = false
      scrollDirectionRef.current = 'none'
      lastScrollTopRef.current = 0
      scrollIdleCenterPageRef.current = 1
      activePageRef.current = 1
      pageDimsMap.current = dims
      let maxW = 0
      for (const d of dims.values()) maxW = Math.max(maxW, d.width)
      maxCanvasWidthRef.current = maxW
      setDimsReady(v => v + 1)
      setBookmarks([])
      fileHashRef.current = hash
      // Load PDF bookmarks/outline
      void (async () => {
        const outline = await doc.getOutline()
        if (outline && outline.length > 0) {
          const bms: { title: string; pageNum: number; children: { title: string; pageNum: number }[] }[] = []
          for (const item of outline) {
            let pageNum = 1
            if (item.dest) {
              try {
                const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest
                if (dest && dest[0]) { const idx = await doc.getPageIndex(dest[0]); pageNum = idx + 1 }
              } catch { /* skip unresolvable dest */ }
            }
            const children: { title: string; pageNum: number }[] = []
            for (const child of item.items || []) {
              let cpn = 1
              if (child.dest) {
                try {
                  const cd = typeof child.dest === 'string' ? await doc.getDestination(child.dest) : child.dest
                  if (cd && cd[0]) { const ci = await doc.getPageIndex(cd[0]); cpn = ci + 1 }
                } catch { /* skip */ }
              }
              children.push({ title: child.title, pageNum: cpn })
            }
            bms.push({ title: item.title, pageNum, children })
          }
          if (loadId === loadIdRef.current) setBookmarks(bms)
        }
      })().catch(() => { /* outline is optional */ })

      if (embedded) {
        setAnnotations(embedded.annotations as PageAnnotations)
        if (embedded.measurements) setMeasurements(embedded.measurements as Record<number, Measurement[]>)
        if (embedded.cropRegions) setCropRegions(embedded.cropRegions)
        if (embedded.layers?.length) {
          setLayers(embedded.layers)
          setActiveLayerId(embedded.layers.find(l => l.visible)?.id ?? 'default')
        }
        if (embedded.calibration) setCalibration(embedded.calibration as CalibrationState)
        if (embedded.commentThreads) setCommentThreads(embedded.commentThreads as CommentThread[])
        if (embedded.stickyNotes) setStickyNotes(embedded.stickyNotes as Record<number, StickyNote[]>)
        if (embedded.polyMeasurements) setPolyMeasurements(embedded.polyMeasurements as Record<number, PolyMeasurement[]>)
        if (embedded.countGroups) setCountGroups(embedded.countGroups as Record<number, CountGroup[]>)
        historyRef.current = [embedded.annotations as PageAnnotations]
        historyIdxRef.current = 0
        addToast({ type: 'success', message: `Restored ${Object.values(embedded.annotations as PageAnnotations).flat().length} annotations from review PDF` })
        return
      }

      if (session) {
        setAnnotations(session.annotations as PageAnnotations)
        setMeasurements(session.measurements as Record<number, Measurement[]>)
        setCalibration(session.calibration as CalibrationState)
        setZoom(session.zoom)
        setCurrentPage(session.currentPage)
        setColor(session.color)
        setFontSize(session.fontSize)
        setFontFamily(session.fontFamily)
        setStrokeWidth(session.strokeWidth)
        setOpacity(session.opacity)
        setActiveTool(session.activeTool as ToolType)
        setBold(session.bold)
        setItalic(session.italic)
        setUnderline(session.underline)
        setStrikethrough(session.strikethrough)
        setTextAlign(session.textAlign as 'left' | 'center' | 'right' | 'justify')
        setTextBgColor(session.textBgColor)
        setLineSpacing(session.lineSpacing)
        if (session.superscript !== undefined) setSuperscript(session.superscript)
        if (session.subscript !== undefined) setSubscript(session.subscript)
        if (session.listType !== undefined) setListType(session.listType as 'none' | 'bullet' | 'numbered')
        setEraserRadius(session.eraserRadius)
        setEraserMode(session.eraserMode as 'partial' | 'object')
        setActiveHighlight(session.activeHighlight as 'highlighter' | 'textHighlight' | 'textStrikethrough')
        setActiveDraw(session.activeDraw as ToolType)
        setActiveText(session.activeText as ToolType)
        if (session.polyMeasurements) setPolyMeasurements(session.polyMeasurements as Record<number, PolyMeasurement[]>)
        if (session.countGroups) setCountGroups(session.countGroups as Record<number, CountGroup[]>)
        if (session.measureMode) setMeasureMode(session.measureMode as MeasureMode)
        if (session.activeCountGroup) setActiveCountGroup(session.activeCountGroup as string)
        if (session.edgeSnappingEnabled !== undefined) setEdgeSnappingEnabled(session.edgeSnappingEnabled as boolean)
        if (session.commentThreads) setCommentThreads(session.commentThreads as CommentThread[])
        if (session.stickyNotes) setStickyNotes(session.stickyNotes as Record<number, StickyNote[]>)
        if (session.layers && Array.isArray(session.layers) && session.layers.length > 0) {
          setLayers(session.layers as AnnotationLayer[])
        }
        if (session.activeLayerId) setActiveLayerId(session.activeLayerId)
        historyRef.current = [session.annotations as PageAnnotations]
        historyIdxRef.current = 0
        pendingScrollRef.current = { scrollTop: session.scrollTop, scrollLeft: session.scrollLeft }
        restoringSessionRef.current = true
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error'
      if (loadId === loadIdRef.current) setLoadError(`Failed to load PDF: ${msg}`)
    } finally {
      if (pendingId) removePDFFromCache(pendingId)
      if (loadId === loadIdRef.current) setLoadingFile(false)
    }
  }, [annotations])

  // ── Warn before closing & flush session ─────────────
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (Object.values(annotations).some(a => a.length > 0)) {
        e.preventDefault()
      }
      const f = pdfFileRef.current
      if (f) {
        const el = scrollRef.current
        saveSession({
          version: 1,
          file: { fileName: f.name, fileSize: f.size },
          fileHash: fileHashRef.current ?? undefined,
          annotations, measurements, pageRotations, calibration,
          zoom, scrollTop: el?.scrollTop ?? 0, scrollLeft: el?.scrollLeft ?? 0, currentPage,
          color, fontSize, fontFamily, strokeWidth, opacity, activeTool,
          bold, italic, underline, strikethrough, textAlign, textBgColor, lineSpacing,
          superscript, subscript, listType,
          eraserRadius, eraserMode, activeHighlight, activeDraw, activeText,
          polyMeasurements, countGroups, measureMode, activeCountGroup, edgeSnappingEnabled,
          commentThreads, stickyNotes,
          layers, activeLayerId,
        } satisfies PdfAnnotateSession)
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [annotations, measurements, pageRotations, calibration,
      zoom, currentPage, color, fontSize, fontFamily, strokeWidth, opacity, activeTool,
      bold, italic, underline, strikethrough, textAlign, textBgColor, lineSpacing,
      superscript, subscript, listType,
      eraserRadius, eraserMode, activeHighlight, activeDraw, activeText,
      polyMeasurements, countGroups, measureMode, activeCountGroup, edgeSnappingEnabled,
      commentThreads, stickyNotes, layers, activeLayerId])

  // ── Debounced session save ─────────────────────────
  useEffect(() => {
    if (!pdfFile) return
    const timer = setTimeout(() => {
      const el = scrollRef.current
      saveSession({
        version: 1,
        file: { fileName: pdfFile.name, fileSize: pdfFile.size },
        fileHash: fileHashRef.current ?? undefined,
        annotations, measurements, pageRotations, calibration,
        zoom, scrollTop: el?.scrollTop ?? 0, scrollLeft: el?.scrollLeft ?? 0, currentPage,
        color, fontSize, fontFamily, strokeWidth, opacity, activeTool,
        bold, italic, underline, strikethrough, textAlign, textBgColor, lineSpacing,
        superscript, subscript, listType,
        eraserRadius, eraserMode, activeHighlight, activeDraw, activeText,
        polyMeasurements, countGroups, measureMode, activeCountGroup, edgeSnappingEnabled,
        commentThreads, stickyNotes,
        layers, activeLayerId,
      } satisfies PdfAnnotateSession)
    }, 1500)
    return () => clearTimeout(timer)
  }, [pdfFile, annotations, measurements, pageRotations, calibration, zoom, currentPage,
      color, fontSize, fontFamily, strokeWidth, opacity, activeTool,
      bold, italic, underline, strikethrough, textAlign, textBgColor, lineSpacing,
      superscript, subscript, listType,
      eraserRadius, eraserMode, activeHighlight, activeDraw, activeText,
      polyMeasurements, countGroups, measureMode, activeCountGroup, edgeSnappingEnabled,
      commentThreads, stickyNotes, layers, activeLayerId])

  // ── Thumbnail loading ────────────────────────────────

  const loadThumbnail = useCallback(async (pageNum: number) => {
    if (loadingThumbs.current.has(pageNum) || !pdfFile) return
    loadingThumbs.current.add(pageNum)
    try {
      const rotation = pageRotationsRef.current[pageNum] ?? 0
      const thumb = await generateThumbnail(pdfFile, pageNum, 300, 0.7, true, rotation)
      if (rotation !== (pageRotationsRef.current[pageNum] ?? 0)) return
      if (pdfFileRef.current !== pdfFile) return
      setThumbnails(prev => ({ ...prev, [pageNum]: thumb }))
    } catch {
      loadingThumbs.current.delete(pageNum)
    }
  }, [pdfFile])

  // ── Render pages via IntersectionObserver + scroll tracking ──

  const renderSinglePage = useCallback(async (pageNum: number) => {
    if (!pdfFile || renderedPagesRef.current.has(pageNum)) return
    const refs = pageRefsMap.current.get(pageNum)
    if (!refs) return
    renderedPagesRef.current.add(pageNum)
    try {
      const rotation = pageRotationsRef.current[pageNum] || 0
      const clampedZoom = Math.min(Math.max(zoomRef.current, 0.25), 4)
      const requestedRs = RENDER_SCALE * clampedZoom
      const dims = pageDimsMap.current.get(pageNum)
      const maxRs = dims ? getMaxRenderScale(dims.width, dims.height) : requestedRs
      const needsTiling = !!dims && shouldUseTileRendering({
        naturalWidth: dims.width,
        naturalHeight: dims.height,
        requestedScale: requestedRs,
        maxRenderScale: maxRs,
        progressiveTileMinPixels: PROGRESSIVE_TILE_MIN_PIXELS,
        progressiveTileMinAxisPx: PROGRESSIVE_TILE_MIN_AXIS_PX,
      })

      // Leave the prior image in place until the replacement is complete.
      if (needsTiling) cancelCanvasRender(refs.pdfCanvas)
      const baseRs = Math.min(requestedRs, maxRs)

      const syncCanvasLayout = (canvasWidth: number, canvasHeight: number): void => {
        if (dims) {
          refs.pdfCanvas.style.width = dims.width + 'px'
          refs.pdfCanvas.style.height = dims.height + 'px'
          refs.annCanvas.style.width = dims.width + 'px'
          refs.annCanvas.style.height = dims.height + 'px'
          if (refs.activeCanvas) {
            refs.activeCanvas.style.width = dims.width + 'px'
            refs.activeCanvas.style.height = dims.height + 'px'
          }
        }
        refs.annCanvas.width = canvasWidth
        refs.annCanvas.height = canvasHeight
        restoreCanvasForRender(refs.annCanvas)
        if (refs.activeCanvas) {
          refs.activeCanvas.width = canvasWidth
          refs.activeCanvas.height = canvasHeight
          restoreCanvasForRender(refs.activeCanvas)
        }
        activeCtxCacheRef.current.delete(pageNum)
        pageRenderScaleRef.current.set(pageNum, baseRs)
        redrawPage(pageNum)
      }

      const prepareOverlayCanvases = (): void => {
        if (!dims) return
        const canvasWidth = Math.max(1, Math.floor(dims.width * baseRs))
        const canvasHeight = Math.max(1, Math.floor(dims.height * baseRs))
        restoreCanvasForRender(refs.pdfCanvas)
        syncCanvasLayout(canvasWidth, canvasHeight)
      }

      const renderBaseCanvas = async (): Promise<void> => {
        await renderPageToCanvas(pdfFile, pageNum, refs.pdfCanvas, baseRs, rotation, true)
        for (const grids of [pageTileGridsRef.current, pendingOldTileGridsRef.current]) {
          teardownTileGrid(grids.get(pageNum))
          grids.delete(pageNum)
        }
        restoreCanvasForRender(refs.pdfCanvas)
        syncCanvasLayout(refs.pdfCanvas.width, refs.pdfCanvas.height)
        rememberReadablePage(pageNum)
      }

      if (needsTiling && dims) {
        // Do not block first visible tiles behind a large capped full-page
        // fallback render. Size the interaction layers now; tiles paint
        // immediately, with the previous surface visible during the transition.
        prepareOverlayCanvases()
      } else {
        await renderBaseCanvas()
      }

      // If the page needs tile rendering, build the grid immediately.
      // Tiles are the primary PDF image in this mode; the full-page
      // pdf-canvas is reserved for small pages or a no-observer fallback.
      // Reuse an existing grid if scale + rotation match.
      if (needsTiling && dims) {
        const existing = pageTileGridsRef.current.get(pageNum)
        const reuse = existing
          && existing.scale === requestedRs
          && existing.rotation === rotation

        if (!reuse) {
          // Double-buffered rebuild: instead of tearing down the old
          // grid before the new one is ready (which causes a white
          // flash), keep the old grid alive until the new grid's
          // initially-visible tiles have rendered. The new grid is
          // inserted just before pdf-canvas — which means between the
          // old grid and pdf-canvas in DOM order — so the new grid's
          // tiles paint ABOVE the old ones. As new tiles fill in,
          // they atomically replace old tiles at the same coordinates.

          // 1. Flush any STALE pending old grid from a prior rebuild
          //    that never finished (rapid repeat-zoom guard).
          const stalePending = pendingOldTileGridsRef.current.get(pageNum)
          if (stalePending) {
            teardownTileGrid(stalePending)
            pendingOldTileGridsRef.current.delete(pageNum)
          }

          // 2. Stash the current grid as the pending old one. Its
          //    observer is disconnected so it stops queueing new
          //    tile renders that would waste work at the old scale.
          if (existing) {
            for (const tile of existing.tiles) {
              if (!tile.rendered) releaseTile(tile)
            }
            existing.observer?.disconnect()
            existing.observer = null
            pendingOldTileGridsRef.current.set(pageNum, existing)
            // Safety net: if the new grid never finishes rendering
            // visible tiles (e.g. page scrolled off-screen before any
            // tile fires its IntersectionObserver callback), tear the
            // old grid down after a bounded delay.
            const stashedOld = existing
            setTimeout(() => {
              const current = pendingOldTileGridsRef.current.get(pageNum)
              if (current === stashedOld) {
                teardownTileGrid(stashedOld)
                pendingOldTileGridsRef.current.delete(pageNum)
              }
            }, 1500)
          }
          // 3. Remove the stale entry from the ACTIVE map before
          //    setting the new one — pageTileGridsRef should reference
          //    the grid that's currently the source of truth.
          pageTileGridsRef.current.delete(pageNum)

          const grid = buildTileGrid({
            pageNum,
            pageContainer: refs.container,
            naturalWidth: dims.width,
            naturalHeight: dims.height,
            scale: requestedRs,
            rotation,
            maxCanvasPixels: getMaxCanvasPixels(),
            preferredMaxTileDim: TILE_PREFERRED_MAX_DIM_PX,
            insertBefore: refs.pdfCanvas,
          })

          // Per-tile IntersectionObserver — tiles render as the user
          // scrolls near them. rootMargin gives a bit of prefetch so
          // tiles pop in before they're strictly visible.
          const scrollEl = scrollRef.current
          if (scrollEl) {
            // Track how many tiles the observer has scheduled for
            // render vs. how many have finished. Once all scheduled
            // tiles complete (and at least one was scheduled), we
            // know the new grid's visible area is stable and can
            // safely tear down the pending old grid.
            let scheduledRenders = 0
            let completedRenders = 0
            let oldGridTornDown = false
            const tryTeardownPendingOld = (): void => {
              if (oldGridTornDown || pageTileGridsRef.current.get(pageNum) !== grid) return
              if (scheduledRenders === 0 || completedRenders < scheduledRenders) return
              oldGridTornDown = true
              if (refs.pdfCanvas.width) collapseCanvasForRelease(refs.pdfCanvas)
              const pending = pendingOldTileGridsRef.current.get(pageNum)
              if (pending) {
                teardownTileGrid(pending)
                pendingOldTileGridsRef.current.delete(pageNum)
              }
            }

            const queueTileRender = (tile: PageTile, priority: number): void => {
              if (tile.rendered || tile.rendering || tile.queued) return
              tile.queued = true
              const renderToken = tile.renderToken + 1
              tile.renderToken = renderToken
              scheduledRenders++
              enqueueTileRender(async () => {
                if (tile.renderToken !== renderToken || !tile.queued || (!tile.inRenderWindow && shouldReleaseTileWhenInactive(pageNum, tile))) {
                  if (tile.renderToken === renderToken) tile.queued = false
                  completedRenders++
                  tryTeardownPendingOld()
                  return
                }

                try {
                  tile.queued = false
                  tile.rendering = true
                  await renderPageTile(
                    pdfFile, pageNum, tile.canvas,
                    requestedRs, rotation,
                    tile.x, tile.y, tile.w, tile.h,
                  )

                  if (tile.renderToken !== renderToken) return
                  tile.rendered = true
                  tile.rendering = false
                  tile.lastTouchedAt = performance.now()
                  rememberReadablePage(pageNum)
                  if (!tile.inRenderWindow && shouldReleaseTileWhenInactive(pageNum, tile)) releaseTile(tile)
                  enforceTileCanvasBudget(activePageRef.current)
                } catch (err: unknown) {
                  if (tile.renderToken === renderToken) {
                    tile.queued = false
                    tile.rendering = false
                  }
                  if (!isRenderingCancelled(err)) {
                    // Non-cancellation failure — leave unrendered;
                    // the observer may retry on the next scroll.
                  }
                } finally {
                  completedRenders++
                  tryTeardownPendingOld()
                }
              }, priority)
            }

            const obs = new IntersectionObserver(
              entries => {
                if (pageTileGridsRef.current.get(pageNum) !== grid) return
                const viewport = scrollEl.getBoundingClientRect()
                const jobs: { tile: PageTile; priority: number }[] = []
                for (const entry of entries) {
                  const touchedAt = performance.now()
                  const el = entry.target as HTMLCanvasElement
                  const tile = grid.tileByCanvas.get(el)
                  if (!tile) continue

                  tile.inRenderWindow = entry.isIntersecting
                  tile.lastTouchedAt = touchedAt

                  if (!entry.isIntersecting) {
                    if ((tile.rendered || tile.rendering || tile.queued) && shouldReleaseTileWhenInactive(pageNum, tile)) releaseTile(tile)
                    continue
                  }

                  const rect = entry.boundingClientRect
                  const visible = rect.bottom > viewport.top && rect.top < viewport.bottom
                    && rect.right > viewport.left && rect.left < viewport.right
                  const priority = getTileRenderPriority({
                    pageNum,
                    activePage: currentPageRef.current,
                    rootTop: viewport.top,
                    tileTop: rect.top,
                    row: tile.row,
                    col: tile.col,
                  })
                  jobs.push({ tile, priority: visible ? priority : priority + 1e12 })
                }
                // Observer entries cover both axes. Enqueue visible pixels before
                // prefetch work, without an extra layout scan of every tile.
                jobs.sort((a, b) => a.priority - b.priority)
                for (const job of jobs) queueTileRender(job.tile, job.priority)
              },
              { root: scrollEl, rootMargin: `${TILE_RENDER_ROOT_MARGIN_PX}px` },
            )
            grid.observer = obs
            for (const tile of grid.tiles) obs.observe(tile.canvas)
          } else {
            void renderBaseCanvas().catch((err: unknown) => {
              if (!isRenderingCancelled(err)) renderedPagesRef.current.delete(pageNum)
            })
          }

          pageTileGridsRef.current.set(pageNum, grid)
        }
      }
    } catch (err: unknown) {
      // A newer renderSinglePage call cancelled this one via renderPageToCanvas —
      // leave renderedPagesRef alone so the new call keeps its entry, and skip
      // the post-render DOM updates above (they'd stomp the new render's canvas).
      if (isRenderingCancelled(err)) return
      renderedPagesRef.current.delete(pageNum)
    }
  }, [pdfFile, redrawPage, enforceTileCanvasBudget, enqueueTileRender, rememberReadablePage, shouldReleaseTileWhenInactive])

  const renderPagesInProtectedWindow = useCallback((
    activePage = currentPageRef.current,
    scrollDirection = scrollDirectionRef.current,
  ) => {
    const pages = getPagesToRenderInProtectedWindow({
      protectedPages: getProtectedPageWindow(),
      renderedPages: renderedPagesRef.current,
      deferNewWork: activeScrollRenderPauseRef.current,
      activePage,
      scrollDirection,
    })
    for (const pageNum of pages) {
      renderSinglePage(pageNum)
    }
  }, [currentPageRef, getProtectedPageWindow, renderSinglePage])

  // Stable thumbnail callbacks — required for React.memo(ThumbnailItem) to skip re-renders
  const handleThumbVisible = useCallback((pageNum: number) => { loadThumbnail(pageNum) }, [loadThumbnail])
  const handleThumbClick = useStableCallback((pageNum: number) => navigateToPage(pageNum))

  // Set up IntersectionObserver once dims are ready
  useEffect(() => {
    if (!pdfFile || pageDimsMap.current.size === 0) return
    // Clean up previous observer
    if (observerRef.current) observerRef.current.disconnect()

    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const pageNum = Number((entry.target as HTMLElement).dataset.page)
            if (pageNum && !activeScrollRenderPauseRef.current && !renderedPagesRef.current.has(pageNum)) {
              renderSinglePage(pageNum)
            }
          }
        }
      },
      { root: scrollRef.current, rootMargin: `${PAGE_RENDER_ROOT_MARGIN_PX}px 0px` },
    )
    observerRef.current = obs

    // Observe all page containers
    for (const [, refs] of pageRefsMap.current) {
      obs.observe(refs.container)
    }
    const initialRenderRaf = requestAnimationFrame(() => renderPagesInProtectedWindow())

    // Restore scroll from session or fit to window on initial load only
    if (restoringSessionRef.current) {
      restoringSessionRef.current = false
      initialFitDoneRef.current = true
      setTimeout(() => {
        const el = scrollRef.current
        const pending = pendingScrollRef.current
        if (el && pending) {
          el.scrollTop = pending.scrollTop
          el.scrollLeft = pending.scrollLeft
          pendingScrollRef.current = null
        }
      }, 150)
    } else if (!initialFitDoneRef.current) {
      initialFitDoneRef.current = true
      if (isMobile) {
        // Mobile phones: fit the document to the narrow viewport so nothing
        // overflows horizontally on first load. Run after layout is ready.
        requestAnimationFrame(() => fitToWindow())
      } else {
        // Always open at 100% zoom — predictable starting point on any screen size/DPR
        setZoom(1.0)
      }
    }

    return () => {
      cancelAnimationFrame(initialRenderRaf)
      obs.disconnect()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfFile, dimsReady, renderSinglePage, renderPagesInProtectedWindow, fitToWindow])

  // Immutable snapshot of the gesture start, assembled from the refs cached in
  // onTouchStart. Pure inputs for the pinch math — shared by the live rAF and
  // the post-setZoom commit so both reproduce the identical (bounded) scroll.
  const pinchStartSnapshot = useCallback((): PinchStart => ({
    originX: pinchOriginRef.current.x,
    originY: pinchOriginRef.current.y,
    startMidX: pinchStartMidClientRef.current.x,
    startMidY: pinchStartMidClientRef.current.y,
    scrollLeft: pinchStartScrollRef.current.left,
    scrollTop: pinchStartScrollRef.current.top,
    startZoom: pinchStartZoomRef.current,
  }), [pinchOriginRef, pinchStartMidClientRef, pinchStartScrollRef, pinchStartZoomRef])

  const getPinchFrame = useCallback((x: number, y: number, target: number) => {
    const b = pinchBoundsRef.current
    // Match the gesture layer's auto margins even before the page is wide
    // enough to scroll. Otherwise the first few frames drift, then reverse.
    const margin = (scale: number) => Math.max(0, (b.clientW - 2 * b.padX - b.naturalW * scale) / 2)
    const start = pinchStartSnapshot()
    return pinchFrame(start, x, y, target,
      maxScroll(b.naturalW, target, 2 * b.padX, b.clientW),
      maxScroll(b.naturalH, target, 2 * b.padY, b.clientH),
      margin(target) - margin(start.startZoom))
  }, [pinchStartSnapshot])

  // Touch page gaps use document units, so the committed layout is the
  // same uniform scale as the preview, including every page above the anchor.
  const commitPinch = useCallback((x: number, y: number, target: number) => {
    const layer = gestureTransformRef.current
    const el = scrollRef.current
    if (!layer || !el) return
    const frame = getPinchFrame(x, y, target)
    layer.style.transform = ''
    el.scrollLeft = frame.scrollLeft
    el.scrollTop = frame.scrollTop
    zoomRef.current = target
  }, [getPinchFrame])

  useLayoutEffect(() => {
    const commit = pinchCommitRef.current
    if (!commit) return
    pinchCommitRef.current = null
    commitPinch(commit.finalMidX, commit.finalMidY, commit.finalZoom)
  }, [zoom, commitPinch])

  // Re-render all visible pages when zoom changes (for pixel-perfect sharpness at every zoom level)
  useEffect(() => {
    if (!pdfFile) return
    const timer = setTimeout(() => {
      const clampedZoom = Math.min(Math.max(zoomRef.current, 0.25), 4)
      const requestedRs = RENDER_SCALE * clampedZoom
      // Work out which pages need a re-render at the new zoom. Four
      // transitions matter:
      //   1. single → single at a different scale (sharpen normally)
      //   2. single → tile (oversized/progressive page or over cap)
      //   3. tile → single (small page below the progressive threshold)
      //   4. tile → tile at a different scale (rebuild grid)
      const windowPages = getProtectedPageWindow()
      const pagesToRerender: number[] = []
      for (const pageNum of renderedPagesRef.current) {
        const dims = pageDimsMap.current.get(pageNum)
        if (!dims) continue
        const maxRs = getMaxRenderScale(dims.width, dims.height)
        const needsTiling = shouldUseTileRendering({
          naturalWidth: dims.width,
          naturalHeight: dims.height,
          requestedScale: requestedRs,
          maxRenderScale: maxRs,
          progressiveTileMinPixels: PROGRESSIVE_TILE_MIN_PIXELS,
          progressiveTileMinAxisPx: PROGRESSIVE_TILE_MIN_AXIS_PX,
        })
        const grid = pageTileGridsRef.current.get(pageNum)

        if (needsTiling) {
          // Want tile mode. Rebuild if we don't have a grid yet, or if
          // its scale is noticeably off from the new target.
          if (!grid || Math.abs(grid.scale - requestedRs) / requestedRs > 0.05) {
            pagesToRerender.push(pageNum)
          }
        } else {
          // Want single-canvas mode. Rebuild if we currently have a
          // tile grid (need to tear it down + render single canvas) or
          // if the stored single-canvas scale is noticeably off.
          const currentRs = pageRenderScaleRef.current.get(pageNum)
          const targetRs = Math.min(requestedRs, maxRs)
          if (grid || !currentRs || Math.abs(currentRs - targetRs) / targetRs > 0.05) {
            pagesToRerender.push(pageNum)
          }
        }
      }
      for (const pageNum of pagesToRerender) {
        // Warm pages are useful at the same zoom. Rebuilding every cached
        // grid at every zoom step wastes both GPU buffers and worker time.
        if (!windowPages.has(pageNum) && pageNum !== activePageRef.current) {
          releasePageResources(pageNum)
          continue
        }
        renderedPagesRef.current.delete(pageNum)
        pageRenderScaleRef.current.delete(pageNum)
        renderSinglePage(pageNum)
      }
    }, 150)
    return () => clearTimeout(timer)
  }, [zoom, pdfFile, renderSinglePage, getProtectedPageWindow, releasePageResources])

  // Scroll-based currentPage tracking
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !pdfFile) return
    lastScrollTopRef.current = el.scrollTop
    scrollIdleCenterPageRef.current = currentPageRef.current
    let rafId = 0
    const onScroll = () => {
      const nextScrollTop = el.scrollTop
      const previousScrollTop = lastScrollTopRef.current
      if (Math.abs(nextScrollTop - previousScrollTop) > 2) {
        scrollDirectionRef.current = nextScrollTop > previousScrollTop ? 'forward' : 'backward'
      }
      lastScrollTopRef.current = nextScrollTop
      activeScrollRenderPauseRef.current = true
      if (scrollRenderIdleTimerRef.current !== null) {
        window.clearTimeout(scrollRenderIdleTimerRef.current)
      }
      scrollRenderIdleTimerRef.current = window.setTimeout(() => {
        scrollRenderIdleTimerRef.current = null
        activeScrollRenderPauseRef.current = false
        const centerPage = scrollIdleCenterPageRef.current || currentPageRef.current
        const scrollDirection = scrollDirectionRef.current
        renderPagesInProtectedWindow(centerPage, scrollDirection)
        schedulePageProxyPrefetch(centerPage, scrollDirection)
        scheduleResourceCleanup(centerPage)
        pumpTileRenderQueue()
      }, ACTIVE_SCROLL_RENDER_IDLE_MS)
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        const scrollRect = el.getBoundingClientRect()
        const viewCenterY = scrollRect.top + scrollRect.height / 2
        const closest = closestPage(pageRefsMap.current.size, readPageBounds, viewCenterY)
        if (closest !== currentPageRef.current) {
          setCurrentPage(closest)
        }
        scrollIdleCenterPageRef.current = closest
        scheduleResourceCleanup(closest)
      })
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(rafId)
      if (scrollRenderIdleTimerRef.current !== null) {
        window.clearTimeout(scrollRenderIdleTimerRef.current)
        scrollRenderIdleTimerRef.current = null
      }
      if (pageProxyPrefetchTimerRef.current !== null) {
        window.clearTimeout(pageProxyPrefetchTimerRef.current)
        pageProxyPrefetchTimerRef.current = null
      }
      activeScrollRenderPauseRef.current = false
    }
  }, [pdfFile, dimsReady, renderPagesInProtectedWindow, schedulePageProxyPrefetch, scheduleResourceCleanup, pumpTileRenderQueue])

  // ── Re-render annotations ────────────────────────────

  // Shared page arrays make edits, drags and undo cheap to invalidate.
  const previousInk = useRef({ annotations, measurements, polyMeasurements, countGroups, stickyNotes, cropRegions })
  useLayoutEffect(() => {
    const prev = previousInk.current
    previousInk.current = { annotations, measurements, polyMeasurements, countGroups, stickyNotes, cropRegions }
    for (const page of renderedPagesRef.current) {
      if (prev.annotations[page] !== annotations[page] || prev.measurements[page] !== measurements[page]
        || prev.polyMeasurements[page] !== polyMeasurements[page] || prev.countGroups[page] !== countGroups[page]
        || prev.stickyNotes[page] !== stickyNotes[page] || prev.cropRegions[page] !== cropRegions[page]) {
        redrawPage(page)
      }
    }
  }, [annotations, measurements, polyMeasurements, countGroups, stickyNotes, cropRegions, redrawPage])

  useEffect(() => { redrawAll() }, [calibration, layers, commentThreads, chatBubbleTarget, findMatches, redrawAll])

  // Clear the old page too when navigating matches or crossing page boundaries.
  const lastDecorated = useRef(new Set<number>())
  const matchPage = findMatches[findIdx]?.pageNum
  useEffect(() => {
    const pages = new Set([activePageRef.current])
    if (matchPage) pages.add(matchPage)
    for (const id of [selectedAnnId, hoveredAnnId, ...selectedAnnIds]) {
      const page = id && annPageMap.get(id)
      if (page) pages.add(page)
    }
    for (const page of new Set([...lastDecorated.current, ...pages])) redrawPage(page)
    lastDecorated.current = pages
  }, [selectedAnnId, selectedAnnIds, selectedMeasureId, selectedArrowIdx, selectTextToolbar, hoveredAnnId,
    editingTextId, matchPage, findIdx, redrawPage])

  // Find & Highlight: navigate to current match page + scroll into view
  const pendingFindNavigationRef = useRef(false)
  const requestFindNavigation = useCallback(() => {
    pendingFindNavigationRef.current = true
  }, [])

  useEffect(() => {
    if (!pendingFindNavigationRef.current) return
    pendingFindNavigationRef.current = false
    if (findMatches.length === 0 || !findMatches[findIdx]) return
    const match = findMatches[findIdx]
    navigateToPage(match.pageNum)
    // Scroll the match into view within the canvas scroll container
    requestAnimationFrame(() => {
      const scrollEl = scrollRef.current
      const refs = pageRefsMap.current.get(match.pageNum)
      if (!scrollEl || !refs) return
      const scale = RENDER_SCALE * zoomRef.current
      const matchCenterX = match.matchX * scale + match.matchW * scale / 2
      const matchCenterY = match.item.y * scale + match.item.height * scale / 2
      const canvasRect = refs.annCanvas.getBoundingClientRect()
      const scrollRect = scrollEl.getBoundingClientRect()
      const targetScrollLeft = scrollEl.scrollLeft + (canvasRect.left - scrollRect.left) + matchCenterX - scrollEl.clientWidth / 2
      const targetScrollTop = scrollEl.scrollTop + (canvasRect.top - scrollRect.top) + matchCenterY - scrollEl.clientHeight / 2
      scrollEl.scrollTo({ left: Math.max(0, targetScrollLeft), top: Math.max(0, targetScrollTop), behavior: 'smooth' })
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findIdx, findMatches])

  // Find & Highlight: search text items when committed query or cache changes
  // Uses a committed query (set on Enter) to avoid running search on every keystroke.
  const executeFind = useCallback((options: { preserveActive?: boolean; navigate?: boolean } = {}) => {
    const raw = findQuery.trim()
    setFindCommittedQuery(raw)
    if (!raw) {
      setFindMatches([])
      setFindIdx(0)
      return
    }
    const matches = findTextMatches(textItemsCacheRef.current, raw, findCaseSensitive)
    const nextIdx = options.preserveActive
      ? reconcileFindIndex(findMatches, matches, findIdx)
      : 0
    setFindMatches(matches)
    setFindIdx(nextIdx)
    if (options.navigate) requestFindNavigation()
  }, [findQuery, findCaseSensitive, findMatches, findIdx, requestFindNavigation])

  // Re-run search when OCR results arrive or case sensitivity changes — only if we have a committed query
  useEffect(() => {
    if (!findCommittedQuery) return
    executeFind({ preserveActive: true, navigate: false })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findCacheTick, findCaseSensitive])

  // Context menu: close on click outside
  useEffect(() => {
    if (!contextMenu) return
    const handler = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [contextMenu])

  // More menu: close on click outside
  useEffect(() => {
    if (!moreMenuOpen) return
    const handler = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [moreMenuOpen])

  // Anchor toolbar and wheel zoom to a point on the actual sheet. A raw
  // scroll ratio also scales the outer margins and desktop page gaps.
  const zoomAnchor = useRef<{ sheet: HTMLElement; x: number; y: number; fx: number; fy: number } | null>(null)
  const zoomAtPoint = useCallback((newZoom: number, x: number, y: number) => {
    if (newZoom === zoomRef.current) return
    const page = closestPage(pageRefsMap.current.size, readPageBounds, y)
    const sheet = pageRefsMap.current.get(page)?.container
    const box = sheet?.getBoundingClientRect()
    if (sheet && box?.width && box.height) {
      zoomAnchor.current = { sheet, x, y, fx: (x - box.left) / box.width, fy: (y - box.top) / box.height }
    }
    setZoom(newZoom)
  }, [readPageBounds])
  const zoomAtCenter = useCallback((newZoom: number) => {
    const el = scrollRef.current
    if (!el) { setZoom(newZoom); return }
    const rect = el.getBoundingClientRect()
    zoomAtPoint(newZoom, rect.left + el.clientWidth / 2, rect.top + el.clientHeight / 2)
  }, [zoomAtPoint])
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current
    zoomAnchor.current = null
    const el = scrollRef.current
    if (!el || !anchor?.sheet.isConnected) return
    const box = anchor.sheet.getBoundingClientRect()
    el.scrollLeft += box.left + box.width * anchor.fx - anchor.x
    el.scrollTop += box.top + box.height * anchor.fy - anchor.y
  }, [zoom])

  // ── Keyboard shortcuts (extracted to useKeyboardShortcuts) ──
  useKeyboardShortcuts({
    editingTextId, annotations, selectedAnnId, selectedAnnIds, selectedMeasureId,
    selectedArrowIdx, activeTool, findOpen, findMatches, contextMenu,
    selectTextToolbar, focusMode,
    activePageRef, textareaRef, zoomRef, spaceHeldRef, panRef,
    measureStartRef, measurePreviewRef, polyPointsRef, polyPreviewRef,
    currentPtsRef, cloudPreviewRef, ocrAbortRef,
    selectTextStartRef, selectTextRectsRef, clipboardRef,
    rubberBandRef, isDrawingRef,
    pdfFileRef, focusModeRef, findInputRef,
    setBold, setItalic, setUnderline, setStrikethrough,
    setFindOpen, setFindIdx, setFindQuery, setFindCommittedQuery,
    setFindMatches, setOcrScanning, setContextMenu, setSelectTextToolbar,
    setSelectedAnnId, setSelectedAnnIds, setSelectedMeasureId, setSelectedArrowIdx,
    setMeasurements, setPolyMeasurements, setAnnotations,
    setActiveTool, setActiveDraw, setActiveText, setActiveHighlight,
    setCanvasCursor, setFocusMode,
    undo, redo, removeAnnotation, commitAnnotation, updateAnnotation,
    pushHistory, redrawAll, redrawPage, fitToWindow, navigateToPage,
    zoomAtCenter, addToast,
  })

  // ── Sync fullscreen exit with focus mode ──────────
  useEffect(() => {
    const handler = (): void => {
      if (!document.fullscreenElement && focusMode) {
        setFocusMode(false)
      }
    }
    document.addEventListener('fullscreenchange', handler)
    return () => document.removeEventListener('fullscreenchange', handler)
  }, [focusMode, setFocusMode])

  // ── Zoom with scroll wheel (cursor-position) ────────

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const handler = (e: WheelEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return
      e.preventDefault()
      const oldZoom = zoomRef.current
      const delta = e.deltaY > 0 ? -0.1 : 0.1
      const newZoom = Math.round(Math.max(0.25, Math.min(4.0, oldZoom + delta)) * 100) / 100
      zoomAtPoint(newZoom, e.clientX, e.clientY)
    }
    el.addEventListener('wheel', handler, { passive: false })
    return () => el.removeEventListener('wheel', handler)
  }, [pdfFile, zoomAtPoint])

  // ── Middle-mouse pan ────────────────────────────────

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const cursor = getMiddleMousePanCursor()
    let capturedPointerId: number | null = null
    let middleMousePanActive = false

    const preventNativeMiddleMouse = (e: MouseEvent | PointerEvent) => {
      if (!shouldHandleMiddleMousePan(e)) return false
      e.preventDefault()
      e.stopPropagation()
      return true
    }

    const clearPan = () => {
      if (!middleMousePanActive) return
      if (capturedPointerId !== null) {
        try { el.releasePointerCapture(capturedPointerId) } catch {}
      }
      capturedPointerId = null
      middleMousePanActive = false
      panRef.current = null
      el.style.cursor = ''
      document.body.style.cursor = ''
      setCanvasCursor(null)
    }

    const onDown = (e: PointerEvent) => {
      if (!preventNativeMiddleMouse(e)) return
      middleMousePanActive = true
      panRef.current = { startX: e.clientX, startY: e.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop }
      capturedPointerId = e.pointerId
      try { el.setPointerCapture(e.pointerId) } catch {}
      el.style.cursor = cursor
      document.body.style.cursor = cursor
      setCanvasCursor(cursor)
    }
    const onMove = (e: PointerEvent) => {
      if (!middleMousePanActive || !panRef.current) return
      e.preventDefault()
      const next = getPannedScrollPosition(panRef.current, e)
      el.scrollLeft = next.scrollLeft
      el.scrollTop = next.scrollTop
    }
    const onMouseDown = (e: MouseEvent) => { preventNativeMiddleMouse(e) }
    const onAuxClick = (e: MouseEvent) => { preventNativeMiddleMouse(e) }
    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerup', clearPan)
    el.addEventListener('pointercancel', clearPan)
    el.addEventListener('mousedown', onMouseDown)
    el.addEventListener('auxclick', onAuxClick)
    document.addEventListener('mouseup', clearPan)
    window.addEventListener('blur', clearPan)
    return () => {
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerup', clearPan)
      el.removeEventListener('pointercancel', clearPan)
      el.removeEventListener('mousedown', onMouseDown)
      el.removeEventListener('auxclick', onAuxClick)
      document.removeEventListener('mouseup', clearPan)
      window.removeEventListener('blur', clearPan)
      clearPan()
    }
  }, [setCanvasCursor])

  // ── Clear in-progress when tool changes ──────────────

  useEffect(() => {
    isDrawingRef.current = false
    currentPtsRef.current = []
    eraserModsRef.current = { removed: new Set(), added: [] }
    generalDragRef.current = null
    rotationDragRef.current = null
    rubberBandRef.current = null
    snapGuidesRef.current = []
    cloudPreviewRef.current = null
    cloudLastClickRef.current = { time: 0, pt: { x: 0, y: 0 } }
    measureStartRef.current = null
    measurePreviewRef.current = null
    polyPointsRef.current = []
    polyPreviewRef.current = null
    setMeasureDropdownOpen(false)
    setStraightLineMode(false)
    if (eraserCursorDivRef.current) eraserCursorDivRef.current.style.display = 'none'
    eraserHoverIdsRef.current = new Set()
    if (!editingTextIdRef.current) setSelectedAnnId(null)
    setSelectedAnnIds(new Set())
    setSelectedArrowIdx(null)
    setSelectedMeasureId(null)
    setCanvasCursor(null)
    textHighlightStartRef.current = null
    textHighlightPreviewRectsRef.current = []
    selectTextStartRef.current = null
    selectTextRectsRef.current = []
    setSelectTextToolbar(null)
    // Highlighter: always force yellow + thick stroke; save previous settings to restore later
    if (activeTool === 'highlighter' || activeTool === 'textHighlight') {
      if (!preHighlightRef.current) {
        preHighlightRef.current = { color, strokeWidth }
      }
      setColor('#FFFF00')
      setStrokeWidth(8)
    } else {
      // Restore previous color & stroke when leaving highlighter
      if (preHighlightRef.current) {
        setColor(preHighlightRef.current.color)
        setStrokeWidth(preHighlightRef.current.strokeWidth)
        preHighlightRef.current = null
      }
      // Text/callout: default to black if color is the app default
      if ((activeTool === 'text' || activeTool === 'callout') && color === '#14B8A6') setColor('#000000')
      // Text strikethrough: default to red
      if (activeTool === 'textStrikethrough' && (color === '#14B8A6' || color === '#FFFF00')) setColor('#FF0000')
    }
    if (editingTextId && activeTool !== 'text' && activeTool !== 'callout') {
      // Commit any open text edit when switching away from text tools
      commitTextEditing()
    }
    // Hide eraser cursor overlay when switching away from eraser tool
    if (activeTool !== 'eraser' && eraserCursorDivRef.current) {
      eraserCursorDivRef.current.style.display = 'none'
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTool])

  // ── Close dropdowns on outside click (single shared listener) ──

  useEffect(() => {
    if (!shapesDropdownOpen && !zoomDropdownOpen && !stampDropdownOpen && !measureDropdownOpen) return
    const handler = (e: PointerEvent) => {
      const t = e.target as Node
      if (shapesDropdownOpen && shapesDropdownRef.current && !shapesDropdownRef.current.contains(t)) setShapesDropdownOpen(false)
      if (zoomDropdownOpen && zoomDropdownRef.current && !zoomDropdownRef.current.contains(t)) setZoomDropdownOpen(false)
      if (stampDropdownOpen && stampDropdownRef.current && !stampDropdownRef.current.contains(t)) setStampDropdownOpen(false)
      if (measureDropdownOpen && measureDropdownRef.current && !measureDropdownRef.current.contains(t)) setMeasureDropdownOpen(false)
    }
    document.addEventListener('pointerdown', handler)
    return () => document.removeEventListener('pointerdown', handler)
  }, [shapesDropdownOpen, zoomDropdownOpen, stampDropdownOpen, measureDropdownOpen])

  // ── Cache text items for text highlight and find ───────────────
  // Avoid starting hundreds of PDF.js jobs at once. Keep all rotations
  // out of the search index except the current one for each page.
  const selectionPage = findOpen ? null : currentPage
  useEffect(() => {
    if (!pdfFile || (!findOpen && !['select', 'textHighlight', 'textStrikethrough'].includes(activeTool))) return
    const file = pdfFile
    let stopped = false
    let refresh: number | undefined
    const cache = textItemsCacheRef.current
    const pagesNeedingOcr: { pageNum: number; rotation: number; cacheKey: string }[] = []
    const scan = async () => {
      const visible = getProtectedPageWindow()
      const pages = findOpen ? Array.from({ length: file.pageCount }, (_, i) => i + 1) : [...visible]
      for (const key of Object.keys(cache)) {
        const [page, rotation] = key.split('_').map(Number)
        if (rotation !== (pageRotations[page] || 0) || (!findOpen && !visible.has(page))) {
          delete cache[key]
          ocrPagesRef.current.delete(key)
        }
      }
      let cursor = 0
      const extract = async () => {
        while (!stopped && cursor < pages.length) {
          const pageNum = pages[cursor++]
          const rotation = pageRotations[pageNum] || 0
          const cacheKey = `${pageNum}_${rotation}`
          if (!cache[cacheKey]) {
            try {
              const result = await extractPositionedText(file, pageNum, rotation)
              if (stopped) return
              cache[cacheKey] = result.items
              if (findOpen && refresh === undefined) {
                refresh = window.setTimeout(() => {
                  refresh = undefined
                  setFindCacheTick(t => t + 1)
                }, 150)
              }
            } catch { continue }
          }
          if ((findOpen || activeTool === 'select') && !ocrPagesRef.current.has(cacheKey)) {
            let chars = 0
            for (const item of cache[cacheKey]) {
              chars += item.text.length
              if (chars >= 20) break
            }
            if (chars < 20) pagesNeedingOcr.push({ pageNum, rotation, cacheKey })
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(3, pages.length) }, extract))
      if (stopped) return
      if (refresh !== undefined) {
        clearTimeout(refresh)
        setFindCacheTick(t => t + 1)
      }
      if (pagesNeedingOcr.length) void runOcrFallback(pagesNeedingOcr)
    }
    // Let fast scrolling settle before extracting text from transient pages.
    const timer = window.setTimeout(scan, findOpen ? 0 : ACTIVE_SCROLL_RENDER_IDLE_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
      clearTimeout(refresh)
      ocrAbortRef.current?.abort()
      setOcrScanning(false)
    }
  }, [pdfFile, activeTool, pageRotations, dimsReady, findOpen, selectionPage, getProtectedPageWindow])

  // ── OCR fallback for scanned pages ─────────────────
  const runOcrFallback = useCallback(async (
    pages: { pageNum: number; rotation: number; cacheKey: string }[],
  ) => {
    if (!pdfFile || pages.length === 0) return

    // Abort any previous OCR run
    ocrAbortRef.current?.abort()
    const abort = new AbortController()
    ocrAbortRef.current = abort

    setOcrScanning(true)
    const canvas = document.createElement('canvas')
    const tesseractWorkerRef: { current: Awaited<ReturnType<typeof createTesseractWorker>> | null } = { current: null }
    const ensureTesseractWorker = async () => {
      if (!tesseractWorkerRef.current) tesseractWorkerRef.current = await createTesseractWorker('eng')
      return tesseractWorkerRef.current
    }

    try {
      const renderScale = 2.0
      for (const { pageNum, rotation, cacheKey } of pages) {
        if (abort.signal.aborted) break
        try {
          // Render page at 2x for good OCR quality
          await renderPageToCanvas(pdfFile, pageNum, canvas, renderScale, rotation)
          if (abort.signal.aborted) break

          let items: FindTextItem[] = []
          try {
            const result = await recognizeCanvasWithPaddle(canvas, pageNum, renderScale)
            items = result.words
          } catch {
            if (abort.signal.aborted) break
            const tesseractWorker = await ensureTesseractWorker()
            if (abort.signal.aborted) break

            // Request blocks output to get word-level bounding boxes
            const result = await tesseractWorker.recognize(canvas, {}, { blocks: true, text: true })
            if (abort.signal.aborted) break
            items = tesseractBlocksToWords(result.data.blocks, renderScale, pageNum)
          }

          if (abort.signal.aborted) break
          ocrPagesRef.current.add(cacheKey)
          if (items.length > 0) {
            textItemsCacheRef.current[cacheKey] = items
            setFindCacheTick(t => t + 1)
          }
        } catch {
          // OCR failed for this page — skip silently
        }
      }
    } catch {
      // Worker creation failed — skip OCR entirely
    } finally {
      if (tesseractWorkerRef.current) await tesseractWorkerRef.current.terminate().catch(() => {})
      canvas.width = 0
      canvas.height = 0
      if (!abort.signal.aborted) setOcrScanning(false)
    }
  }, [pdfFile])

  // Clean up OCR on unmount or file change
  useEffect(() => {
    return () => { ocrAbortRef.current?.abort() }
  }, [pdfFile])

  // Clear OCR region state when switching away from ocrRegion tool
  useEffect(() => {
    if (activeTool !== 'ocrRegion') {
      setOcrRegionResult(null)
      ocrRegionPreviewRef.current = null
      ocrRegionStartRef.current = null
    }
  }, [activeTool])

  useLayoutEffect(() => {
    if (!editingTextId) return
    const field = textareaRef.current
    field?.focus({ preventScroll: true })
    if (field) field.setSelectionRange(field.value.length, field.value.length)
    redrawPage(activePageRef.current)
  }, [editingTextId, isMobile, redrawPage])

  // ── Close text selection toolbar on scroll ──────────

  useEffect(() => {
    const el = scrollRef.current
    if (!el || !selectTextToolbar) return
    const handler = () => { setSelectTextToolbar(null); redrawAll() }
    el.addEventListener('scroll', handler, { passive: true })
    return () => el.removeEventListener('scroll', handler)
  }, [selectTextToolbar, redrawAll])

  // ── Pinch-to-zoom for touch devices (phones AND tablets) ──────────
  // Continuously re-derives the zoom anchor from the current finger
  // midpoint every frame, so pinch+pan feels like zooming into a map.
  // Gated on isTouchDevice (any-pointer: coarse), NOT isMobile — iPads use the
  // desktop layout (width > 767px) yet still need pinch-to-zoom. Mouse-only
  // desktops never fire touch events, so attaching the listeners is harmless.
  // Native touch events with passive:false suppress iOS Safari's native zoom.
  useEffect(() => {
    if (!isTouchDevice) return
    const el = scrollRef.current
    if (!el) return

    const onTouchStart = (ev: TouchEvent): void => {
      // A fresh 2-finger touch while a pinch is already active: reset cleanly.
      if (ev.touches.length === 2 && pinchActiveRef.current) {
        if (pinchRafIdRef.current !== null) {
          cancelAnimationFrame(pinchRafIdRef.current)
          pinchRafIdRef.current = null
        }
        pinchPendingRef.current = null
        const gestureEl = gestureTransformRef.current
        if (gestureEl) {
          gestureEl.style.transform = ''
          gestureEl.style.transformOrigin = '0 0'
        }
        pinchActiveRef.current = false
      }

      if (ev.touches.length === 2) {
        const t0 = ev.touches[0], t1 = ev.touches[1]
        const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY)
        const midX = (t0.clientX + t1.clientX) / 2
        const midY = (t0.clientY + t1.clientY) / 2

        // Read layout ONCE here — never during the gesture (avoids per-frame
        // forced reflows). Padding + container rect don't change mid-pinch.
        const rect = el.getBoundingClientRect()
        const padded = paddedWrapperRef.current
        const cs = padded ? getComputedStyle(padded) : null
        const padL = cs ? (parseFloat(cs.paddingLeft) || 24) : 24
        const padT = cs ? (parseFloat(cs.paddingTop) || 24) : 24
        const startScrollLeft = el.scrollLeft
        const startScrollTop = el.scrollTop

        pinchActiveRef.current = true
        pinchStartZoomRef.current = zoomRef.current
        pinchLocalZoomRef.current = zoomRef.current
        pinchStartDistRef.current = Math.max(1, dist)
        pinchMidClientRef.current = { x: midX, y: midY }
        pinchStartMidClientRef.current = { x: midX, y: midY }
        pinchStartScrollRef.current = { left: startScrollLeft, top: startScrollTop }
        const layer = gestureTransformRef.current
        const origin = layer?.getBoundingClientRect()
        pinchOriginRef.current = {
          x: origin?.left ?? rect.left + padL - startScrollLeft,
          y: origin?.top ?? rect.top + padT - startScrollTop,
        }
        const layout = zoomLayoutRef.current?.getBoundingClientRect()
        const sz = pinchStartZoomRef.current
        pinchBoundsRef.current = {
          clientW: el.clientWidth, clientH: el.clientHeight,
          naturalW: (layout?.width ?? 0) / sz,
          naturalH: (layout?.height ?? 0) / sz,
          padX: padL, padY: padT,
        }
        pendingTextTap.current = null
        panRef.current = null
        textDragRef.current = null
        generalDragRef.current = null
        rotationDragRef.current = null
        rubberBandRef.current = null
        setIsDraggingAnn(false)
        const ctx = activeCtxCacheRef.current.get(activePageRef.current)
        if (ctx) ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
        cancelAnimationFrame(rafIdRef.current)
        rafRunningRef.current = false

        if (isDrawingRef.current) {
          isDrawingRef.current = false
          currentPtsRef.current = []
          currentPressureRef.current = []
        }
      }
    }

    const onTouchMove = (ev: TouchEvent): void => {
      if (ev.touches.length >= 2) ev.preventDefault()
      if (!pinchActiveRef.current || ev.touches.length < 2) return

      const t0 = ev.touches[0], t1 = ev.touches[1]
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY)
      const midX = (t0.clientX + t1.clientX) / 2
      const midY = (t0.clientY + t1.clientY) / 2
      const ratio = dist / pinchStartDistRef.current
      const targetZoom = Math.min(4.0, Math.max(0.25, pinchStartZoomRef.current * ratio))

      // Only stash the pending frame here. pinchLocalZoomRef / pinchMidClientRef
      // are updated in the rAF below, so they reflect the LAST RENDERED frame —
      // never a touchmove whose rAF gets cancelled at touchend. The commit
      // anchors to exactly what's on screen, so the page doesn't jump on lift.
      pinchPendingRef.current = { zoom: targetZoom, midX, midY }

      if (pinchRafIdRef.current === null) {
        pinchRafIdRef.current = requestAnimationFrame(() => {
          pinchRafIdRef.current = null
          const pending = pinchPendingRef.current
          if (!pending) return
          pinchPendingRef.current = null
          const gestureEl = gestureTransformRef.current
          if (!gestureEl) return

          // ONE composited transform — no layout reads, no native scroll writes.
          // Anchors the start-midpoint content under the current midpoint, so
          // the page tracks the fingers smoothly (Google Maps feel). Clamped to
          // the real scroll range at this zoom, so the preview can't show a
          // position the commit would have to snap back from.
          const frame = getPinchFrame(pending.midX, pending.midY, pending.zoom)
          // translate3d (not translate) forces a GPU/compositor layer so iOS
          // Safari repaints the transform DURING the gesture. iOS throttles
          // main-thread paint mid-touch, but compositor-thread transforms keep
          // updating — without this the page doesn't visibly zoom on iPad.
          gestureEl.style.transform = `translate3d(${frame.tx}px, ${frame.ty}px, 0) scale(${frame.s})`
          // Record the last RENDERED frame so the touchend commit anchors to
          // exactly this on-screen state (prevents the end-of-gesture jump).
          pinchLocalZoomRef.current = pending.zoom
          pinchMidClientRef.current = { x: pending.midX, y: pending.midY }
        })
      }
    }

    const onTouchEnd = (ev: TouchEvent): void => {
      if (!pinchActiveRef.current || ev.touches.length >= 2) return
      pinchActiveRef.current = false
      if (pinchRafIdRef.current !== null) {
        cancelAnimationFrame(pinchRafIdRef.current)
        pinchRafIdRef.current = null
      }
      pinchPendingRef.current = null

      // Commit the EXACT zoom the last live frame rendered (already clamped to
      // [0.25, 4] in the rAF). No rounding: the commit's pinchFrame must use the
      // identical zoom so the scroll matches the live frame to the pixel — any
      // rounding here shifts content far from the anchor (a visible "jump" when
      // the page is large / deeply scrolled). The zoom % label rounds for display.
      const finalZoom = pinchLocalZoomRef.current
      if (finalZoom !== pinchStartZoomRef.current) {
        const mid = pinchMidClientRef.current // last RENDERED midpoint
        // Stash the final midpoint + zoom. The post-setZoom layout effect
        // recomputes the bounded scroll via pinchFrame from the same gesture
        // start, so the committed position equals the last live frame — no jump.
        pinchCommitRef.current = {
          finalMidX: mid.x,
          finalMidY: mid.y,
          finalZoom,
        }
        setZoom(finalZoom)
      } else {
        // A two-finger pan or a gesture against the zoom limit still moves.
        const mid = pinchMidClientRef.current
        commitPinch(mid.x, mid.y, finalZoom)
      }
      panRef.current = null
      setCanvasCursor(null)
      requestAnimationFrame(() => pumpTileRenderQueue())
    }

    el.addEventListener('touchstart', onTouchStart, { passive: false })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd)
    el.addEventListener('touchcancel', onTouchEnd)
    const onDocGesture = (e: Event) => e.preventDefault()
    document.addEventListener('gesturestart', onDocGesture, { passive: false } as EventListenerOptions)

    return () => {
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchEnd)
      document.removeEventListener('gesturestart', onDocGesture)
      if (pinchRafIdRef.current !== null) cancelAnimationFrame(pinchRafIdRef.current)
      pinchRafIdRef.current = null
      pinchPendingRef.current = null
      pinchActiveRef.current = false
      activeTouchIdsRef.current.clear()
      touchPositionsRef.current.clear()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfFile, isTouchDevice])

  // ── Mobile edge-swipe + 3-finger gestures ───────────
  // Runs only when the mobile layout is active. Native touch listeners on
  // the scroll element so we can inspect the first touch position and
  // decide whether it's an edge swipe (open a drawer) or regular drawing.
  useEffect(() => {
    if (!isMobile) return
    const el = scrollRef.current
    if (!el) return

    const EDGE_PX = 20
    const TOP_PEEK_PX = 80
    const THRESHOLD_PX = 60
    const THREE_FINGER_MS = 400

    let gesture:
      | null
      | { kind: 'edge-left' | 'edge-right' | 'top-peek'; startX: number; startY: number }
      | { kind: 'three-finger'; startX: number; startT: number } = null
    let consumed = false

    const onTouchStart = (ev: TouchEvent): void => {
      consumed = false
      // Three-finger gesture takes priority
      if (ev.touches.length === 3) {
        const avgX = (ev.touches[0].clientX + ev.touches[1].clientX + ev.touches[2].clientX) / 3
        gesture = { kind: 'three-finger', startX: avgX, startT: Date.now() }
        ev.preventDefault()
        return
      }
      if (ev.touches.length !== 1) { gesture = null; return }
      const t = ev.touches[0]
      const rect = el.getBoundingClientRect()
      const localX = t.clientX - rect.left
      const localY = t.clientY - rect.top
      if (localX <= EDGE_PX) {
        gesture = { kind: 'edge-left', startX: t.clientX, startY: t.clientY }
      } else if (localX >= rect.width - EDGE_PX) {
        gesture = { kind: 'edge-right', startX: t.clientX, startY: t.clientY }
      } else if (localY <= TOP_PEEK_PX) {
        gesture = { kind: 'top-peek', startX: t.clientX, startY: t.clientY }
      } else {
        gesture = null
      }
    }

    const onTouchMove = (ev: TouchEvent): void => {
      if (!gesture || consumed) return
      if (gesture.kind === 'three-finger') {
        if (ev.touches.length !== 3) { gesture = null; return }
        if (Date.now() - gesture.startT > THREE_FINGER_MS) { gesture = null; return }
        const avgX = (ev.touches[0].clientX + ev.touches[1].clientX + ev.touches[2].clientX) / 3
        const dx = avgX - gesture.startX
        if (Math.abs(dx) > THRESHOLD_PX) {
          consumed = true
          ev.preventDefault()
          if (dx < 0) { if (canUndo) undo() }
          else { if (canRedo) redo() }
          gesture = null
        }
        return
      }
      if (ev.touches.length !== 1) { gesture = null; return }
      const t = ev.touches[0]
      const dx = t.clientX - gesture.startX
      const dy = t.clientY - gesture.startY
      if (gesture.kind === 'edge-left') {
        if (dx > THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) {
          consumed = true
          ev.preventDefault()
          setMobileThumbSheetOpen(true)
          gesture = null
        }
      } else if (gesture.kind === 'edge-right') {
        if (dx < -THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) {
          consumed = true
          ev.preventDefault()
          setDrawerOpen(true)
          gesture = null
        }
      } else if (gesture.kind === 'top-peek') {
        if (dy > THRESHOLD_PX && Math.abs(dy) > Math.abs(dx)) {
          consumed = true
          ev.preventDefault()
          setMobileTopOverlayOpen(true)
          gesture = null
        }
      }
    }

    const onTouchEnd = (): void => { gesture = null }

    el.addEventListener('touchstart', onTouchStart, { passive: false })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd)
    el.addEventListener('touchcancel', onTouchEnd)

    // Peek bar swipe-down (a separate attach because it's not inside scrollRef)
    const peekBar = document.querySelector<HTMLElement>('[data-mobile-peek-bar]')
    let peekStart: { x: number; y: number } | null = null
    const peekStartHandler = (ev: TouchEvent): void => {
      if (ev.touches.length !== 1) { peekStart = null; return }
      peekStart = { x: ev.touches[0].clientX, y: ev.touches[0].clientY }
    }
    const peekMoveHandler = (ev: TouchEvent): void => {
      if (!peekStart || ev.touches.length !== 1) return
      const dy = ev.touches[0].clientY - peekStart.y
      if (dy > THRESHOLD_PX) {
        setMobileTopOverlayOpen(true)
        peekStart = null
      }
    }
    const peekEndHandler = (): void => { peekStart = null }
    peekBar?.addEventListener('touchstart', peekStartHandler, { passive: true })
    peekBar?.addEventListener('touchmove', peekMoveHandler, { passive: true })
    peekBar?.addEventListener('touchend', peekEndHandler)

    return () => {
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchEnd)
      peekBar?.removeEventListener('touchstart', peekStartHandler)
      peekBar?.removeEventListener('touchmove', peekMoveHandler)
      peekBar?.removeEventListener('touchend', peekEndHandler)
    }
  }, [isMobile, canUndo, canRedo, undo, redo, setMobileThumbSheetOpen, setDrawerOpen, setMobileTopOverlayOpen])

  // ── Pointer handlers ─────────────────────────────────

  // Work in tile-local pixels when the high-resolution PDF has no base canvas.
  // The annotation canvas may use a lower scale to stay within GPU limits.
  const snapMeasurement = useStableCallback((page: number, pt: Point): Point | null => {
    if (!edgeSnappingEnabled) return null
    const grid = pageTileGridsRef.current.get(page)
    if (grid) {
      const x = pt.x * grid.scale, y = pt.y * grid.scale
      const tile = grid.tiles.find(t => t.rendered && x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h)
      if (!tile) return null
      const offsetX = tile.x / grid.scale, offsetY = tile.y / grid.scale
      const result = snapToEdge(tile.canvas, { x: pt.x - offsetX, y: pt.y - offsetY }, grid.scale, precisionSnapMode)
      return result.snapped ? { x: result.point.x + offsetX, y: result.point.y + offsetY } : null
    }
    const canvas = pageRefsMap.current.get(page)?.pdfCanvas
    if (!canvas?.width) return null
    const result = snapToEdge(canvas, pt, pageRenderScaleRef.current.get(page) ?? RENDER_SCALE, precisionSnapMode)
    return result.snapped ? result.point : null
  })

  const createTextBox = useStableCallback((page: number, start: Point, end: Point) => {
    const dims = pageDimsMap.current.get(page)
    if (!dims || (activeTool !== 'text' && activeTool !== 'callout')) return
    activePageRef.current = page
    setSelectedArrowIdx(null)
    const box = placeTextBox(start, end, dims)
    const ann: Annotation = {
      id: genId(), type: activeTool, createdAt: Date.now(), ...box, text: '',
      color, fontSize, fontFamily, strokeWidth: 1, opacity: opacity / 100,
      bold, italic, underline, strikethrough, textAlign, superscript, subscript, listType, lineHeight: lineSpacing,
      ...(activeTool === 'callout' ? { arrows: [], borderColor: calloutBorder, backgroundColor: calloutFill }
        : { backgroundColor: textBgColor || undefined }),
      ...(activeLayerId !== 'default' ? { layerId: activeLayerId } : {}),
    }
    setAnnotations(prev => ({ ...prev, [page]: [...(prev[page] || []), ann] }))
    editOrigin.current = ann
    editingTextIdRef.current = ann.id
    setSelectedAnnId(ann.id)
    setEditingTextId(ann.id)
  })

  const handlePointerDown = useCallback((e: React.PointerEvent, pageNum: number) => {
    if (e.button !== 0) return

    // Touch/stylus optimization: track active touches
    if (e.pointerType === 'touch') {
      activeTouchIdsRef.current.add(e.pointerId)
      touchPositionsRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

      // Pinch init is now handled by the touch event listener on the
      // scroll container — see the useEffect above. Pointer events
      // here just track touches and cancel drawing for 2+ fingers.

      // Stylus-only drawing still allows a deliberate tap to type. Any
      // movement or second contact cancels the tap and leaves panning intact.
      if (pencilOnlyMode) {
        pendingTextTap.current = TEXT_TYPES.has(activeTool) && activeTouchIdsRef.current.size === 1
          ? { pointer: e.pointerId, page: pageNum, x: e.clientX, y: e.clientY } : null
        e.currentTarget.setPointerCapture(e.pointerId)
        const el = scrollRef.current
        if (el) {
          panRef.current = { startX: e.clientX, startY: e.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop }
          setCanvasCursor('grabbing')
        }
        return
      }

      // Normal mode: 2+ simultaneous touches = pan/zoom, not draw.
      // Cancel any drawing the first finger started — the gesture is now
      // a pinch/pan, and leftover isDrawingRef would cause the drawing
      // commit path to fire on pointer-up (wasting work + potential
      // jank from redrawPage during the pinch commit).
      if (activeTouchIdsRef.current.size >= 2 && isDrawingRef.current) {
        isDrawingRef.current = false
        currentPtsRef.current = []
        currentPressureRef.current = []
      }
      if (activeTouchIdsRef.current.size >= 2) {
        const el = scrollRef.current
        if (el) {
          panRef.current = { startX: e.clientX, startY: e.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop }
          setCanvasCursor('grabbing')
        }
        return
      }
    }

    // Pen events go straight to drawing tools; filter palm rests (very low pressure)
    if (e.pointerType === 'pen' && e.pressure < 0.01) return

    // Space-to-pan: start panning instead of tool action
    if (spaceHeldRef.current) {
      const el = scrollRef.current
      if (el) {
        panRef.current = { startX: e.clientX, startY: e.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop }
        setCanvasCursor('grabbing')
      }
      return
    }
    if (editingTextIdRef.current) {
      const current = getAnnotation(editingTextIdRef.current, pageNum)
      if (current && hitTest(getPointForPage(pageNum, e), current, 3 / zoom)) {
        refocusText()
        return
      }
      commitTextEditing()
      return
    }
    activePageRef.current = pageNum
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = getPointForPage(pageNum, e)

    // Manual double-click detection (pointerdown.detail is always 0 in Chromium)
    const now = Date.now()
    const dblLast = dblClickRef.current
    const isDoubleClick = (now - dblLast.time) < 400 && Math.hypot(pt.x - dblLast.pt.x, pt.y - dblLast.pt.y) < 20
    dblClickRef.current = { time: now, pt }

    // ── Measure tool: mode-aware click placement ──
    if (activeTool === 'measure') {
      const snappedPt = snapMeasurement(pageNum, pt) ?? pt

      // ── Distance mode (existing behavior with edge snapping) ──
      if (measureMode === 'distance') {
        const pageMeas = measurements[pageNum] || []
        for (const m of pageMeas) {
          if (hitTestMeasurementLabel(pt, m, 20)) {
            setSelectedMeasureId(m.id)
            setCalibrateMeasureId(m.id)
            setCalibrateValue('')
            setCalibrateModalOpen(true)
            return
          }
        }
        const endpointThreshold = 10 / zoom
        for (const m of pageMeas) {
          const dStart = Math.hypot(pt.x - m.startPt.x, pt.y - m.startPt.y)
          const dEnd = Math.hypot(pt.x - m.endPt.x, pt.y - m.endPt.y)
          if (dStart < endpointThreshold) {
            setSelectedMeasureId(m.id)
            measureStartRef.current = m.endPt
            measurePreviewRef.current = m.startPt
            setMeasurements(prev => ({ ...prev, [pageNum]: (prev[pageNum] || []).filter(ms => ms.id !== m.id) }))
            return
          }
          if (dEnd < endpointThreshold) {
            setSelectedMeasureId(m.id)
            measureStartRef.current = m.startPt
            measurePreviewRef.current = m.endPt
            setMeasurements(prev => ({ ...prev, [pageNum]: (prev[pageNum] || []).filter(ms => ms.id !== m.id) }))
            return
          }
        }
        if (measureStartRef.current) {
          const m: Measurement = { id: crypto.randomUUID(), startPt: measureStartRef.current, endPt: snappedPt, page: pageNum }
          setMeasurements(prev => ({ ...prev, [pageNum]: [...(prev[pageNum] || []), m] }))
          setSelectedMeasureId(m.id)
          measureStartRef.current = null
          measurePreviewRef.current = null
          redrawPage(pageNum)
        } else {
          measureStartRef.current = snappedPt
          measurePreviewRef.current = snappedPt
          setSelectedMeasureId(null)
        }
        return
      }

      // ── Polylength mode ──
      if (measureMode === 'polylength') {
        if (isDoubleClick && polyPointsRef.current.length >= 2) {
          const pm: PolyMeasurement = { id: crypto.randomUUID(), mode: 'polylength', points: [...polyPointsRef.current], page: pageNum }
          setPolyMeasurements(prev => ({ ...prev, [pageNum]: [...(prev[pageNum] || []), pm] }))
          polyPointsRef.current = []
          polyPreviewRef.current = null
          setSelectedMeasureId(pm.id)
          redrawPage(pageNum)
          return
        }
        polyPointsRef.current.push(snappedPt)
        redrawPage(pageNum)
        return
      }

      // ── Area mode ──
      if (measureMode === 'area') {
        const pts = polyPointsRef.current
        if (pts.length >= 3) {
          const dFirst = Math.hypot(snappedPt.x - pts[0].x, snappedPt.y - pts[0].y)
          if (isDoubleClick || dFirst < 15 / zoom) {
            const pm: PolyMeasurement = { id: crypto.randomUUID(), mode: 'area', points: [...pts], page: pageNum, closed: true }
            setPolyMeasurements(prev => ({ ...prev, [pageNum]: [...(prev[pageNum] || []), pm] }))
            polyPointsRef.current = []
            polyPreviewRef.current = null
            setSelectedMeasureId(pm.id)
            redrawPage(pageNum)
            return
          }
        }
        pts.push(snappedPt)
        redrawPage(pageNum)
        return
      }

      // ── Angle mode (three clicks: A, B=vertex, C) ──
      if (measureMode === 'angle') {
        const pts = polyPointsRef.current
        if (pts.length >= 2) {
          // Third click: commit the angle measurement
          const pm: PolyMeasurement = { id: crypto.randomUUID(), mode: 'angle', points: [pts[0], pts[1], snappedPt], page: pageNum }
          setPolyMeasurements(prev => ({ ...prev, [pageNum]: [...(prev[pageNum] || []), pm] }))
          polyPointsRef.current = []
          polyPreviewRef.current = null
          setSelectedMeasureId(pm.id)
          redrawPage(pageNum)
          return
        }
        pts.push(snappedPt)
        redrawPage(pageNum)
        return
      }

      // ── Count mode ──
      if (measureMode === 'count') {
        if (!activeCountGroup) {
          setCountGroupModalOpen(true)
          return
        }
        setCountGroups(prev => {
          const page = prev[pageNum] || []
          return { ...prev, [pageNum]: page.map(g => g.id === activeCountGroup ? { ...g, points: [...g.points, snappedPt] } : g) }
        })
        redrawPage(pageNum)
        return
      }

      return
    }

    // ── Select tool ──
    if (activeTool === 'select') {
      // If editing text, commit first
      if (editingTextId) commitTextEditing()

      // Check rotation handle on any selected annotation
      if (selectedAnnId) {
        const selAnn = getAnnotation(selectedAnnId)
        if (selAnn) {
          const rotBounds = getAnnotationBounds(selAnn)
          if (rotBounds) {
            const rs = pageRenderScaleRef.current.get(pageNum) ?? RENDER_SCALE
            const rotLineLenDoc = 24 / rs  // 24 canvas-px converted to doc coords
            const topCenterX = rotBounds.x + rotBounds.w / 2
            const rotHandleY = rotBounds.y - rotLineLenDoc
            const rotDist = Math.hypot(pt.x - topCenterX, pt.y - rotHandleY)
            if (rotDist < 10 / rs + 4) {  // generous hit area
              isDrawingRef.current = true
              rotationDragRef.current = {
                annId: selAnn.id,
                centerX: rotBounds.x + rotBounds.w / 2,
                centerY: rotBounds.y + rotBounds.h / 2,
                startAngle: Math.atan2(pt.y - (rotBounds.y + rotBounds.h / 2), pt.x - (rotBounds.x + rotBounds.w / 2)),
                origRotation: selAnn.rotation || 0,
              }
              return
            }
          }
        }
      }

      // Check resize handles or body click on selected text/callout
      if (selectedAnnId) {
        const ann = getAnnotation(selectedAnnId)
        if (ann && (ann.type === 'text' || ann.type === 'callout') && ann.width && ann.height) {
          if (isDoubleClick && hitTest(pt, ann, 4 / zoom)) {
            setActiveTool(ann.type)
            enterEditMode(ann.id)
            return
          }
          const handleThreshold = HANDLE_SIZE / zoom + 4
          const handle = hitTestHandle(pt, ann, handleThreshold)
          if (handle) {
            isDrawingRef.current = true
            textDragRef.current = {
              annId: ann.id, mode: handle, startPt: pt,
              origPoints: [...ann.points], origWidth: ann.width, origHeight: ann.height,
              origArrows: ann.arrows ? [...ann.arrows] : undefined,
            }
            return
          }
          // Click inside selected text/callout body → start move drag;
          // if it turns out to be a click (no significant movement), enter edit mode on pointerUp
          if (hitTest(pt, ann, 4 / zoom)) {
            isDrawingRef.current = true
            textDragRef.current = {
              annId: ann.id, mode: 'move', startPt: pt,
              origPoints: [...ann.points], origWidth: ann.width, origHeight: ann.height,
              origArrows: ann.arrows ? [...ann.arrows] : undefined,
            }
            return
          }
        }
      }

      // Hit-test all annotations
      const hitAnn = findAnnotationAt(pt)

      // Ctrl+click (Cmd on Mac): toggle annotation in/out of multi-selection
      if (hitAnn && (e.ctrlKey || e.metaKey)) {
        const newIds = new Set(selectedAnnIds)
        if (newIds.has(hitAnn.id)) {
          newIds.delete(hitAnn.id)
        } else {
          newIds.add(hitAnn.id)
        }
        setSelectedAnnIds(newIds)
        setSelectedAnnId(newIds.size > 0 ? [...newIds][newIds.size - 1] : null)
        return // don't start a drag
      }

      if (hitAnn) {
        setSelectedAnnId(hitAnn.id)
        setSelectedAnnIds(new Set())
        // Sync properties bar to selected annotation
        setColor(hitAnn.color)
        setStrokeWidth(hitAnn.strokeWidth)
        setOpacity(Math.round(hitAnn.opacity * 100))
        setFillColor(hitAnn.fillColor || null)
        setCornerRadius(hitAnn.cornerRadius || 0)
        setDashPattern(hitAnn.dashPattern || 'solid')
        setArrowStart(hitAnn.arrowStart || false)
        if (hitAnn.type === 'text' || hitAnn.type === 'callout') {
          setFontFamily(hitAnn.fontFamily || 'Arial')
          setFontSize(hitAnn.fontSize || DEFAULT_FONT_SIZE)
          setBold(hitAnn.bold || false)
          setItalic(hitAnn.italic || false)
          setUnderline(hitAnn.underline || false)
          setStrikethrough(hitAnn.strikethrough || false)
          if (hitAnn.type === 'text') setTextBgColor(hitAnn.backgroundColor || null)
          setLineSpacing(hitAnn.lineHeight || 1.3)
          setTextAlign(hitAnn.textAlign || 'left')
          setSuperscript(hitAnn.superscript || false)
          setSubscript(hitAnn.subscript || false)
          setListType(hitAnn.listType || 'none')
        }
        // Click text/callout → first click selects (grab cursor), double-click enters edit mode
        if (hitAnn.type === 'text' || hitAnn.type === 'callout') {
          if (isDoubleClick) {
            // Double-click: enter edit mode immediately
            setActiveTool(hitAnn.type === 'callout' ? 'callout' : 'text')
            enterEditMode(hitAnn.id)
          } else {
            // Single-click: select — start move drag so the user can drag to reposition
            isDrawingRef.current = true
            generalDragRef.current = {
              annId: hitAnn.id, startPt: pt, origPoints: [...hitAnn.points],
            }
          }
          return
        }
        // For non-text annotations, start general move drag
        isDrawingRef.current = true
        generalDragRef.current = {
          annId: hitAnn.id, startPt: pt, origPoints: [...hitAnn.points],
        }
        return
      }

      // Check if click point is on embedded PDF text → start text selection drag
      setSelectTextToolbar(null)
      const currentRotation = pageRotationsRef.current[pageNum] || 0
      const cacheKey = `${pageNum}_${currentRotation}`
      const textItems = textItemsCacheRef.current[cacheKey] || []
      if (textItems.length > 0 && isPointInAnyTextItem(pt, textItems)) {
        isDrawingRef.current = true
        selectTextStartRef.current = pt
        selectTextRectsRef.current = []
        setSelectedAnnId(null)
        setSelectedAnnIds(new Set())
        return
      }

      // Empty space: start rubber band selection (or click-to-deselect on pointer up)
      rubberBandRef.current = { startPt: pt, currentPt: pt }
      isDrawingRef.current = true
      return
    }

    // ── Cloud/Polygon tool: click-to-place vertices ──
    if (activeTool === 'cloud' || activeTool === 'polygon') {
      const now = Date.now()
      const last = cloudLastClickRef.current
      const isDbl = (now - last.time) < 400 && Math.hypot(pt.x - last.pt.x, pt.y - last.pt.y) < 20
      cloudLastClickRef.current = { time: now, pt }

      // Auto-close: click near first vertex to close polygon
      const closeThreshold = 15 / zoom
      if (!isDbl && currentPtsRef.current.length >= 3) {
        const first = currentPtsRef.current[0]
        if (Math.hypot(pt.x - first.x, pt.y - first.y) < closeThreshold) {
          const pts = [...currentPtsRef.current]
          const ann: Annotation = {
            id: genId(), type: activeTool as 'cloud' | 'polygon',
            createdAt: Date.now(),
            points: pts, color, strokeWidth, opacity: opacity / 100, fontSize,
            ...(fillColor ? { fillColor } : {}),
            ...(dashPattern !== 'solid' ? { dashPattern } : {}),
          }
          commitAnnotation(ann)
          currentPtsRef.current = []
          cloudPreviewRef.current = null
          cloudLastClickRef.current = { time: 0, pt: { x: 0, y: 0 } }
          redrawPage(pageNum)
          return
        }
      }

      // Double-click: finalize polygon if we have enough vertices
      if (isDbl && currentPtsRef.current.length >= 3) {
        const pts = [...currentPtsRef.current]
        const ann: Annotation = {
          id: genId(), type: activeTool as 'cloud' | 'polygon',
          createdAt: Date.now(),
          points: pts, color, strokeWidth, opacity: opacity / 100, fontSize,
          ...(fillColor ? { fillColor } : {}),
          ...(dashPattern !== 'solid' ? { dashPattern } : {}),
        }
        commitAnnotation(ann)
        setSelectedAnnId(ann.id)
        // Tools stay active (no auto-revert to select)
        currentPtsRef.current = []
        cloudPreviewRef.current = null
        cloudLastClickRef.current = { time: 0, pt: { x: 0, y: 0 } }
        redrawPage(pageNum)
        return
      }
      // Single click: add vertex
      currentPtsRef.current.push(pt)
      cloudPreviewRef.current = pt
      redrawPage(pageNum)
      return
    }

    // Text and callouts share the same click, move and resize gestures.
    if (activeTool === 'text' || activeTool === 'callout') {
      const selected = selectedAnnId ? getAnnotation(selectedAnnId) : undefined
      const handle = selected?.type === activeTool ? hitTestHandle(pt, selected, HANDLE_SIZE / zoom + 4) : null
      const hit = handle ? selected : activeTool === 'text' ? findTextAnnotationAt(pt) : findCalloutAt(pt)
      setSelectedArrowIdx(null)
      isDrawingRef.current = true
      if (hit?.width && hit.height) {
        setSelectedAnnId(hit.id)
        textDragRef.current = {
          annId: hit.id, mode: handle ?? 'move', startPt: pt, origPoints: hit.points,
          origWidth: hit.width, origHeight: hit.height,
        }
        return
      }
      setSelectedAnnId(null)
      currentPtsRef.current = [pt]
      return
    }

    // ── Text Highlight / Strikethrough tool: click-drag selection ──
    if (activeTool === 'textHighlight' || activeTool === 'textStrikethrough') {
      isDrawingRef.current = true
      textHighlightStartRef.current = pt
      textHighlightPreviewRectsRef.current = []
      return
    }

    // ── Stamp tool: click to place ──
    if (activeTool === 'stamp') {
      const isDateStamp = activeStampPreset.label === 'DATE'
      const stampW = isDateStamp ? 150 : 120
      const ann: Annotation = {
        id: genId(),
        createdAt: Date.now(),
        type: 'stamp',
        points: [{ x: pt.x - stampW / 2, y: pt.y - 20 }],
        color: activeStampPreset.color,
        strokeWidth: 2,
        opacity: opacity / 100,
        fontSize: 16,
        width: stampW,
        height: 40,
        stampType: activeStampPreset.label,
        backgroundColor: activeStampPreset.bg,
        ...(isDateStamp ? { text: new Date().toLocaleDateString() } : {}),
      }
      commitAnnotation(ann)
      setSelectedAnnId(ann.id)
      return
    }

    // ── Image Stamp tool: click to place image ──
    if (activeTool === 'imageStamp' && pendingImageRef.current) {
      const dataUrl = pendingImageRef.current
      const img = new Image()
      img.src = dataUrl
      const placeImage = () => {
        const natW = img.naturalWidth || 200
        const natH = img.naturalHeight || 200
        const maxDocW = 200
        const s = Math.min(1, maxDocW / natW)
        const docW = natW * s
        const docH = natH * s
        const ann: Annotation = {
          id: genId(),
          createdAt: Date.now(),
          type: 'imageStamp',
          points: [{ x: pt.x - docW / 2, y: pt.y - docH / 2 }, { x: pt.x + docW / 2, y: pt.y + docH / 2 }],
          color: '#000000',
          strokeWidth: 0,
          opacity: opacity / 100,
          fontSize: 16,
          width: docW,
          height: docH,
          imageDataUrl: dataUrl,
          ...(activeLayerId !== 'default' ? { layerId: activeLayerId } : {}),
        }
        imageStampCacheRef.current.set(ann.id, img)
        commitAnnotation(ann)
        setSelectedAnnId(ann.id)
        pendingImageRef.current = null
      }
      if (img.complete) placeImage()
      else img.onload = placeImage
      return
    }

    // ── Note (sticky note) tool: click to place ──
    if (activeTool === 'note') {
      const noteRefs = pageRefsMap.current.get(pageNum)
      const noteRs = pageRenderScaleRef.current.get(pageNum) ?? RENDER_SCALE
      // Check if clicking an existing sticky note — toggle its expanded state
      const pageNotes = stickyNotes[pageNum] || []
      for (const note of pageNotes) {
        if (hitTestStickyNote(pt, note, noteRs)) {
          // Toggle minimized/expanded
          setStickyNotes(prev => ({
            ...prev,
            [pageNum]: (prev[pageNum] || []).map(n =>
              n.id === note.id ? { ...n, minimized: !n.minimized } : n
            ),
          }))
          // Open chat bubble
          if (noteRefs) {
            const rect = noteRefs.annCanvas.getBoundingClientRect()
            const screenX = rect.left + note.point.x * zoom
            const screenY = rect.top + note.point.y * zoom
            setChatBubbleTarget({ annotationId: note.id, position: { x: screenX, y: screenY } })
          }
          redrawPage(pageNum)
          return
        }
      }
      // Place a new sticky note
      const newNote: StickyNote = {
        id: genId(),
        point: pt,
        page: pageNum,
        color: activeStickyColor,
        text: '',
        minimized: true,
      }
      setStickyNotes(prev => ({
        ...prev,
        [pageNum]: [...(prev[pageNum] || []), newNote],
      }))
      // Open chat bubble for the new note
      if (noteRefs) {
        const canvasRect = noteRefs.annCanvas.getBoundingClientRect()
        const sx = canvasRect.left + (pt.x / noteRs) * zoom
        const sy = canvasRect.top + (pt.y / noteRs) * zoom
        setChatBubbleTarget({ annotationId: newNote.id, position: { x: sx, y: sy } })
      }
      redrawPage(pageNum)
      return
    }

    // ── Crop tool: start dragging crop region ──
    if (activeTool === 'ocrRegion') {
      ocrRegionStartRef.current = pt
      ocrRegionPreviewRef.current = null
      setOcrRegionResult(null)
      isDrawingRef.current = true
      return
    }

    if (activeTool === 'crop') {
      cropDrawRef.current = { startPt: pt }
      isDrawingRef.current = true
      currentPtsRef.current = [pt]
      return
    }

    // ── Click-to-select (only for non-drawing tools) ──
    if (!DRAW_TYPES.has(activeTool) && activeTool !== 'eraser' && activeTool !== 'highlighter') {
      // Check sticky notes first (they render on top)
      const selectRs = pageRenderScaleRef.current.get(pageNum) ?? RENDER_SCALE
      const selectRefs = pageRefsMap.current.get(pageNum)
      const pageNotes = stickyNotes[pageNum] || []
      for (const note of pageNotes) {
        if (hitTestStickyNote(pt, note, selectRs)) {
          if (selectRefs) {
            const rect = selectRefs.annCanvas.getBoundingClientRect()
            const screenX = rect.left + note.point.x * zoom
            const screenY = rect.top + note.point.y * zoom
            setChatBubbleTarget({ annotationId: note.id, position: { x: screenX, y: screenY } })
          }
          return
        }
      }
      const hitAny = findAnnotationAt(pt)
      if (hitAny) {
        setSelectedAnnId(hitAny.id)
        setSelectedAnnIds(new Set())
        // Sync properties bar to selected annotation
        setColor(hitAny.color)
        setStrokeWidth(hitAny.strokeWidth)
        setOpacity(Math.round(hitAny.opacity * 100))
        if (hitAny.type === 'text' || hitAny.type === 'callout') {
          setFontFamily(hitAny.fontFamily || 'Arial')
          setFontSize(hitAny.fontSize || DEFAULT_FONT_SIZE)
          setBold(hitAny.bold || false)
          setItalic(hitAny.italic || false)
          setUnderline(hitAny.underline || false)
          setStrikethrough(hitAny.strikethrough || false)
          setTextBgColor(hitAny.backgroundColor || null)
          setLineSpacing(hitAny.lineHeight || 1.3)
          setTextAlign(hitAny.textAlign || 'left')
          setSuperscript(hitAny.superscript || false)
          setSubscript(hitAny.subscript || false)
          setListType(hitAny.listType || 'none')
        }
        // Double-click text/callout → edit mode
        if ((hitAny.type === 'text' || hitAny.type === 'callout') && isDoubleClick) {
          enterEditMode(hitAny.id)
        }
        return
      }
      setSelectedAnnId(null)
      setSelectedAnnIds(new Set())
    }

    isDrawingRef.current = true

    // Capture initial pressure for freehand drawing
    if (activeTool === 'pencil' || activeTool === 'highlighter') {
      currentPressureRef.current = [e.pressure]
    }

    if (activeTool === 'eraser') {
      eraserModsRef.current = { removed: new Set(), added: [] }
      eraserHoverIdsRef.current = new Set()
      // eraserRadius is the visual cursor radius in VIEWPORT CSS pixels.
      // The document renders inside a CSS `transform: scale(zoom)` wrapper,
      // so 1 viewport CSS pixel = 1/zoom doc CSS pixels. The old formula
      // divided by an extra RENDER_SCALE, which made the actual hit area
      // 2–3x smaller than the visible circle (noticeably broken on mobile
      // where the fit-to-window zoom is well below 1).
      const docRadius = eraserRadius / zoom
      const pageAnns = annotations[pageNum] || []
      for (const ann of pageAnns) {
        if (eraserMode === 'object') {
          if ((ann.type === 'pencil' || ann.type === 'highlighter') && !ann.rects) {
            const effectiveR = docRadius + ann.strokeWidth / 2
            if (pathHitsCircle(ann.points, pt, effectiveR)) eraserModsRef.current.removed.add(ann.id)
          } else if (hitTest(pt, ann, docRadius)) {
            eraserModsRef.current.removed.add(ann.id)
          }
        } else {
          if ((ann.type === 'pencil' || ann.type === 'highlighter') && !ann.rects) {
            const effectiveR = docRadius + ann.strokeWidth / 2
            const hasHit = pathHitsCircle(ann.points, pt, effectiveR)
            if (hasHit) {
              eraserModsRef.current.removed.add(ann.id)
              eraserModsRef.current.added.push(...splitPathByEraser(ann, pt, effectiveR))
            }
          } else if (ann.type === 'text' || ann.type === 'callout') {
            if (hitTest(pt, ann, docRadius)) eraserModsRef.current.removed.add(ann.id)
          } else if (hitTest(pt, ann, docRadius)) {
            if (ann.rects) {
              eraserModsRef.current.removed.add(ann.id)
            } else {
              const polyline = shapeToPolyline(ann)
              const effectiveR = docRadius + ann.strokeWidth / 2
              const tempAnn: Annotation = { ...ann, type: 'pencil', points: polyline, smooth: false }
              eraserModsRef.current.removed.add(ann.id)
              eraserModsRef.current.added.push(...splitPathByEraser(tempAnn, pt, effectiveR))
            }
          }
        }
      }
      redrawPage(pageNum)
      return
    }

    currentPtsRef.current = [pt]
    scheduleRender()
  }, [getPointForPage, activeTool, annotations, editingTextId, selectedAnnId, selectTextToolbar,
      commitTextEditing, commitAnnotation, getAnnotation, findTextAnnotationAt, findCalloutAt, findAnnotationAt, redrawPage, scheduleRender,
      eraserRadius, eraserMode, zoom, color, strokeWidth, fontSize, opacity, fontFamily, bold, italic, underline, textAlign,
      activeStampPreset, pencilOnlyMode, selectedAnnIds, measureMode, measurements, stickyNotes, activeStickyColor, fillColor, dashPattern,
      edgeSnappingEnabled, precisionSnapMode])

  const handlePointerMove = useCallback((e: React.PointerEvent, pageNum: number) => {
    // Track cursor position for hover tooltip — update DOM directly to avoid re-renders on every move
    hoverPosRef.current = { x: e.clientX, y: e.clientY }
    if (tooltipDivRef.current) {
      tooltipDivRef.current.style.left = `${e.clientX + 14}px`
      tooltipDivRef.current.style.top = `${e.clientY - 28}px`
    }
    // Touch handling: pinch is handled by the touch event listener on
    // the scroll container. Pointer events here just handle drawing
    // and pencilOnlyMode pan.
    if (e.pointerType === 'touch') {
      touchPositionsRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

      // If a pinch is active (handled by touch events), skip all
      // pointer-event processing — the touch handler owns the gesture.
      if (pinchActiveRef.current) return

      // pencilOnlyMode: single-finger pan
      if (pencilOnlyMode && activeTouchIdsRef.current.size === 1 && panRef.current) {
        const tap = pendingTextTap.current
        if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 6) pendingTextTap.current = null
        const el = scrollRef.current
        if (el) {
          el.scrollLeft = panRef.current.scrollLeft - (e.clientX - panRef.current.startX)
          el.scrollTop = panRef.current.scrollTop - (e.clientY - panRef.current.startY)
        }
        return
      }
    }
    // Space-to-pan: scroll viewport
    if (spaceHeldRef.current && panRef.current) {
      const el = scrollRef.current
      if (el) {
        el.scrollLeft = panRef.current.scrollLeft - (e.clientX - panRef.current.startX)
        el.scrollTop = panRef.current.scrollTop - (e.clientY - panRef.current.startY)
      }
      return
    }
    // Use active page for drawing operations (pointer capture keeps events on starting page)
    const ap = activePageRef.current
    // Eraser cursor — update fixed overlay div directly to avoid state re-renders
    if (activeTool === 'eraser' && eraserCursorDivRef.current) {
      const size = eraserRadius * 2
      const style = eraserCursorDivRef.current.style
      style.display = 'block'
      style.left = `${e.clientX - eraserRadius}px`
      style.top = `${e.clientY - eraserRadius}px`
      style.width = `${size}px`
      style.height = `${size}px`

      // Eraser hover feedback: hit-test annotations under cursor when not actively erasing
      if (!isDrawingRef.current) {
        const hoverPt = getPointForPage(pageNum, e)
        const docRadius = eraserRadius / zoom
        const pageAnns = annotations[pageNum] || []
        const newHoverIds = new Set<string>()
        for (const ann of pageAnns) {
          if ((ann.type === 'pencil' || ann.type === 'highlighter') && !ann.rects) {
            const effectiveR = docRadius + ann.strokeWidth / 2
            if (pathHitsCircle(ann.points, hoverPt, effectiveR)) newHoverIds.add(ann.id)
          } else if (hitTest(hoverPt, ann, docRadius)) {
            newHoverIds.add(ann.id)
          }
        }
        // Only redraw if the hover set changed
        const prev = eraserHoverIdsRef.current
        if (newHoverIds.size !== prev.size || [...newHoverIds].some(id => !prev.has(id))) {
          eraserHoverIdsRef.current = newHoverIds
          redrawPage(pageNum)
        }
      }
    }

    if (activeTool === 'measure') {
      const distance = measureMode === 'distance' && measureStartRef.current
      const polygon = ['polylength', 'area', 'angle'].includes(measureMode) && polyPointsRef.current.length
      if (distance || polygon) {
        const point = getPointForPage(ap, e)
        measureSnapActiveRef.current = snapMeasurement(ap, point)
        const preview = measureSnapActiveRef.current ?? point
        if (distance) measurePreviewRef.current = preview
        else polyPreviewRef.current = preview
        scheduleRender()
        return
      }
    }

    // Cloud polygon: track cursor for preview
    if ((activeTool === 'cloud' || activeTool === 'polygon') && currentPtsRef.current.length > 0) {
      cloudPreviewRef.current = getPointForPage(ap, e)
      scheduleRender()
      return
    }

    // OCR Region: draw selection rectangle preview
    if (activeTool === 'ocrRegion' && ocrRegionStartRef.current && isDrawingRef.current) {
      const start = ocrRegionStartRef.current
      const cur = getPointForPage(ap, e)
      ocrRegionPreviewRef.current = {
        x: Math.min(start.x, cur.x), y: Math.min(start.y, cur.y),
        w: Math.abs(cur.x - start.x), h: Math.abs(cur.y - start.y),
      }
      scheduleRender()
      return
    }

    // Crop tool: draw dashed rectangle preview
    if (activeTool === 'crop' && cropDrawRef.current && isDrawingRef.current) {
      currentPtsRef.current = [cropDrawRef.current.startPt, getPointForPage(ap, e)]
      scheduleRender()
      return
    }

    // ── Cursor tracking for handles/annotations ──
    if (!isDrawingRef.current && (activeTool === 'text' || activeTool === 'callout')) {
      const hoverPt = getPointForPage(pageNum, e)
      if (selectedAnnId) {
        const selAnn = (annotations[ap] || []).find(a => a.id === selectedAnnId)
        if (selAnn) {
          const handleThreshold = HANDLE_SIZE / zoom + 4
          const handle = hitTestHandle(hoverPt, selAnn, handleThreshold)
          if (handle) { setCanvasCursor(HANDLE_CURSOR_MAP[handle]); return }
          if (hitTest(hoverPt, selAnn, 4 / zoom)) { setCanvasCursor('text'); return }
        }
      }
      // Check if hovering over any text/callout annotation
      const targetType = activeTool === 'text' ? 'text' : 'callout'
      const pageAnns = annotations[ap] || []
      for (let i = pageAnns.length - 1; i >= 0; i--) {
        if (pageAnns[i].type === targetType && hitTest(hoverPt, pageAnns[i], 4 / zoom)) { setCanvasCursor('text'); return }
      }
      setCanvasCursor(null)
    }

    // ── Cursor tracking for select tool handles/annotations/text ──
    if (!isDrawingRef.current && activeTool === 'select') {
      const hoverPt = getPointForPage(pageNum, e)
      // 0. Check rotation handle on selected annotation
      if (selectedAnnId) {
        const rotSelAnn = (annotations[ap] || []).find(a => a.id === selectedAnnId)
        if (rotSelAnn) {
          const rotBounds = getAnnotationBounds(rotSelAnn)
          if (rotBounds) {
            const rs = pageRenderScaleRef.current.get(ap) ?? RENDER_SCALE
            const rotLineLenDoc = 24 / rs
            const topCenterX = rotBounds.x + rotBounds.w / 2
            const rotHandleY = rotBounds.y - rotLineLenDoc
            if (Math.hypot(hoverPt.x - topCenterX, hoverPt.y - rotHandleY) < 10 / rs + 4) {
              setCanvasCursor('grab'); return
            }
          }
        }
      }
      // 1. Check resize handles on selected annotation
      if (selectedAnnId) {
        const selAnn = (annotations[ap] || []).find(a => a.id === selectedAnnId)
        if (selAnn) {
          const handleThreshold = HANDLE_SIZE / zoom + 4
          const handle = hitTestHandle(hoverPt, selAnn, handleThreshold)
          if (handle) { setCanvasCursor(HANDLE_CURSOR_MAP[handle]); return }
          if (hitTest(hoverPt, selAnn, 4 / zoom)) {
            setCanvasCursor((selAnn.type === 'text' || selAnn.type === 'callout') ? 'grab' : 'move')
            return
          }
        }
      }
      // 2. Check if hovering over any annotation
      const hoveredAnn = findAnnotationAt(hoverPt, pageNum)
      // Only setState when value changes — avoids full re-render on every mouse move
      const newHoveredId = hoveredAnn?.id ?? null
      if (newHoveredId !== hoveredAnnIdRef.current) {
        hoveredAnnIdRef.current = newHoveredId
        setHoveredAnnId(newHoveredId)
      }
      if (hoveredAnn) {
        // Show I-beam for text/callout annotations, move for everything else
        setCanvasCursor((hoveredAnn.type === 'text' || hoveredAnn.type === 'callout') ? 'text' : 'move')
        return
      }
      // 3. Check if hovering over embedded PDF text → I-beam
      const currentRotation = pageRotationsRef.current[pageNum] || 0
      const cacheKey = `${pageNum}_${currentRotation}`
      const textItems = textItemsCacheRef.current[cacheKey] || []
      if (textItems.length > 0 && isPointInAnyTextItem(hoverPt, textItems)) {
        setCanvasCursor('text'); return
      }
      // 4. Default arrow
      setCanvasCursor(null)
    }

    if (!isDrawingRef.current) return
    const pt = getPointForPage(ap, e)

    // Rubber band selection: update current point and redraw overlay
    if (activeTool === 'select' && rubberBandRef.current) {
      rubberBandRef.current.currentPt = pt
      setCanvasCursor('crosshair')
      scheduleRender()
      return
    }

    // Rotation drag: compute angle delta and update annotation
    if (rotationDragRef.current) {
      const drag = rotationDragRef.current
      const currentAngle = Math.atan2(pt.y - drag.centerY, pt.x - drag.centerX)
      const deltaAngle = (currentAngle - drag.startAngle) * (180 / Math.PI)
      const newRotation = drag.origRotation + deltaAngle
      const finalRotation = e.shiftKey
        ? Math.round(newRotation / 15) * 15
        : Math.round(newRotation)
      setAnnotations(prev => ({
        ...prev,
        [ap]: (prev[ap] || []).map(a =>
          a.id === drag.annId ? { ...a, rotation: ((finalRotation % 360) + 360) % 360 } : a
        ),
      }))
      setCanvasCursor('grabbing')
      return
    }

    // General drag (select tool: moving shapes)
    if (generalDragRef.current) {
      const drag = generalDragRef.current
      const dx = pt.x - drag.startPt.x
      const dy = pt.y - drag.startPt.y
      if (selectedAnnIds.size > 1 && selectedAnnIds.has(drag.annId)) {
        // Multi-select: move all selected annotations by the same delta
        setAnnotations(prev => ({
          ...prev,
          [ap]: (prev[ap] || []).map(a =>
            selectedAnnIds.has(a.id)
              ? { ...a, points: a.points.map(p => ({ x: p.x + dx, y: p.y + dy })) }
              : a
          ),
        }))
        // Update startPt so delta stays incremental
        drag.startPt = pt
        drag.origPoints = drag.origPoints.map(p => ({ x: p.x + dx, y: p.y + dy }))
      } else {
        const newPoints = drag.origPoints.map(p => ({ x: p.x + dx, y: p.y + dy }))
        setAnnotations(prev => ({
          ...prev,
          [ap]: (prev[ap] || []).map(a =>
            a.id === drag.annId ? { ...a, points: newPoints } : a
          ),
        }))
      }
      // Snap guides: compute from current annotation bounds (pre-state-update is fine
      // since getAnnotationBounds reads from the annotations object which reflects
      // the latest committed state; for incremental multi-select the startPt was just updated)
      if (!e.altKey) {
        if (selectedAnnIds.size > 1 && selectedAnnIds.has(drag.annId)) {
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
          for (const a of (annotations[ap] || [])) {
            if (!selectedAnnIds.has(a.id)) continue
            const b = getAnnotationBounds(a)
            if (!b) continue
            const bx = b.x + dx, by = b.y + dy
            if (bx < minX) minX = bx
            if (by < minY) minY = by
            if (bx + b.w > maxX) maxX = bx + b.w
            if (by + b.h > maxY) maxY = by + b.h
          }
          if (minX < Infinity) {
            updateSnapGuidesMulti(minX, minY, maxX - minX, maxY - minY, selectedAnnIds, false, ap)
          }
        } else {
          // Compute bounds from the new positions (origPoints + delta)
          const newPts = drag.origPoints.map(p => ({ x: p.x + dx, y: p.y + dy }))
          if (newPts.length > 0) {
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
            for (const p of newPts) {
              if (p.x < minX) minX = p.x
              if (p.y < minY) minY = p.y
              if (p.x > maxX) maxX = p.x
              if (p.y > maxY) maxY = p.y
            }
            const dims = pageDimsMap.current.get(ap)
            if (dims) {
              const others = (annotations[ap] || []).filter(a => a.id !== drag.annId)
              snapGuidesRef.current = computeSnapGuides(
                boundsFromRect(minX, minY, (maxX - minX) || 2, (maxY - minY) || 2),
                others, dims.width, dims.height,
              )
            }
          }
        }
      } else {
        snapGuidesRef.current = []
      }
      // Drag-to-delete: track whether pointer is over trash zone
      if (!isDraggingAnn) setIsDraggingAnn(true)
      const tz = trashZoneRef.current
      if (tz) {
        const tzRect = tz.getBoundingClientRect()
        const over = e.clientX >= tzRect.left && e.clientX <= tzRect.right &&
                     e.clientY >= tzRect.top && e.clientY <= tzRect.bottom
        if (over !== isOverTrash) setIsOverTrash(over)
      }
      return
    }

    if (textDragRef.current) {
      const drag = textDragRef.current
      const dims = pageDimsMap.current.get(ap)
      const ann = annotations[ap]?.find(a => a.id === drag.annId)
      if (!ann || !dims) return
      const moved = dragTextBox(ann, drag, pt, dims)
      setAnnotations(prev => ({ ...prev, [ap]: prev[ap].map(a => a.id === ann.id ? moved : a) }))
      snapGuidesRef.current = e.altKey ? [] : computeSnapGuides(
        boundsFromRect(moved.points[0].x, moved.points[0].y, moved.width!, moved.height!),
        annotations[ap].filter(a => a.id !== ann.id), dims.width, dims.height,
      )
      if (drag.mode === 'move') {
        setCanvasCursor('grabbing')
        if (activeTool === 'select') {
          setIsDraggingAnn(true)
          const box = trashZoneRef.current?.getBoundingClientRect()
          if (box) setIsOverTrash(e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom)
        }
      }
      return
    }

    // Select tool: flow-based text selection preview during drag
    if (activeTool === 'select' && selectTextStartRef.current) {
      const selRotation = pageRotationsRef.current[ap] || 0
      const cacheKey = `${ap}_${selRotation}`
      const items = textItemsCacheRef.current[cacheKey] || []
      selectTextRectsRef.current = flowSelectTextItems(items, selectTextStartRef.current, pt)
      scheduleRender()
      return
    }

    // Text highlight/strikethrough: update preview rects
    if ((activeTool === 'textHighlight' || activeTool === 'textStrikethrough') && textHighlightStartRef.current) {
      const start = textHighlightStartRef.current
      const selRect = {
        x: Math.min(start.x, pt.x),
        y: Math.min(start.y, pt.y),
        w: Math.abs(pt.x - start.x),
        h: Math.abs(pt.y - start.y),
      }
      const hlRotation = pageRotationsRef.current[ap] || 0
      const cacheKey = `${ap}_${hlRotation}`
      const items = textItemsCacheRef.current[cacheKey] || []
      textHighlightPreviewRectsRef.current = findIntersectingTextItems(items, selRect)
      scheduleRender()
      return
    }

    if (TEXT_TYPES.has(activeTool)) {
      currentPtsRef.current = [currentPtsRef.current[0], pt]
      scheduleRender()
      return
    }

    if (activeTool === 'eraser') {
      // eraserRadius is the visual cursor radius in VIEWPORT CSS pixels.
      // The document renders inside a CSS `transform: scale(zoom)` wrapper,
      // so 1 viewport CSS pixel = 1/zoom doc CSS pixels. The old formula
      // divided by an extra RENDER_SCALE, which made the actual hit area
      // 2–3x smaller than the visible circle (noticeably broken on mobile
      // where the fit-to-window zoom is well below 1).
      const docRadius = eraserRadius / zoom
      const mods = eraserModsRef.current
      const removedBefore = mods.removed.size
      let fragmentChanged = false
      const pageAnns = annotations[ap] || []
      for (const ann of pageAnns) {
        if (mods.removed.has(ann.id)) continue
        if (eraserMode === 'object') {
          // Object mode: delete whole annotation on hit
          if ((ann.type === 'pencil' || ann.type === 'highlighter') && !ann.rects) {
            const effectiveR = docRadius + ann.strokeWidth / 2
            if (pathHitsCircle(ann.points, pt, effectiveR)) mods.removed.add(ann.id)
          } else if (hitTest(pt, ann, docRadius)) {
            mods.removed.add(ann.id)
          }
        } else {
          // Partial mode: split paths at eraser boundary
          if ((ann.type === 'pencil' || ann.type === 'highlighter') && !ann.rects) {
            const effectiveR = docRadius + ann.strokeWidth / 2
            if (pathHitsCircle(ann.points, pt, effectiveR)) {
              mods.removed.add(ann.id)
              mods.added.push(...splitPathByEraser(ann, pt, effectiveR))
            }
          } else if (ann.type === 'text' || ann.type === 'callout') {
            if (hitTest(pt, ann, docRadius)) mods.removed.add(ann.id)
          } else if (hitTest(pt, ann, docRadius)) {
            if (ann.rects) {
              mods.removed.add(ann.id)
            } else {
              const polyline = shapeToPolyline(ann)
              const effectiveR = docRadius + ann.strokeWidth / 2
              const tempAnn: Annotation = { ...ann, type: 'pencil', points: polyline, smooth: false }
              mods.removed.add(ann.id)
              mods.added.push(...splitPathByEraser(tempAnn, pt, effectiveR))
            }
          }
        }
      }
      // In object mode, also remove any previously-added fragments that get hit
      if (eraserMode === 'object') {
        mods.added = mods.added.filter(frag => {
          const effectiveR = docRadius + frag.strokeWidth / 2
          return !pathHitsCircle(frag.points, pt, effectiveR)
        })
      } else {
        const newAdded: Annotation[] = []
        for (const frag of mods.added) {
          const effectiveR = docRadius + frag.strokeWidth / 2
          if (pathHitsCircle(frag.points, pt, effectiveR)) {
            fragmentChanged = true
            newAdded.push(...splitPathByEraser(frag, pt, effectiveR))
          } else {
            newAdded.push(frag)
          }
        }
        mods.added = newAdded
      }
      if (fragmentChanged || mods.removed.size !== removedBefore) scheduleRender()
      return
    }

    if (activeTool === 'pencil' || activeTool === 'highlighter') {
      if (straightLineMode) {
        currentPtsRef.current = [currentPtsRef.current[0], pt]
        currentPressureRef.current = [currentPressureRef.current[0], e.pressure]
      } else {
        // Get coalesced events for smoother curves (Apple Pencil, stylus)
        const nativeEvent = e.nativeEvent as PointerEvent
        const samples = nativeEvent.getCoalescedEvents?.()
        if (samples?.length) {
          for (const sample of samples) {
            currentPtsRef.current.push(getPointForPage(ap, sample))
            currentPressureRef.current.push(sample.pressure)
          }
        } else {
          currentPtsRef.current.push(pt)
          currentPressureRef.current.push(e.pressure)
        }
      }
      scheduleRender()
    } else {
      const start = currentPtsRef.current[0]
      let dx = pt.x - start.x
      let dy = pt.y - start.y

      // Shift-constrain proportions (square/circle) or angles (line/arrow)
      if (e.shiftKey && start) {
        if (activeTool === 'rectangle' || activeTool === 'circle') {
          const side = Math.max(Math.abs(dx), Math.abs(dy))
          dx = side * Math.sign(dx || 1)
          dy = side * Math.sign(dy || 1)
        } else if (activeTool === 'line' || activeTool === 'arrow') {
          const angle = Math.atan2(dy, dx)
          const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4)
          const dist = Math.hypot(dx, dy)
          dx = dist * Math.cos(snapped)
          dy = dist * Math.sin(snapped)
        }
      }

      // Alt+drag: draw from center (rectangle/circle)
      let p0: Point
      let p1: Point
      if (e.altKey && (activeTool === 'rectangle' || activeTool === 'circle')) {
        p0 = { x: start.x - Math.abs(dx), y: start.y - Math.abs(dy) }
        p1 = { x: start.x + Math.abs(dx), y: start.y + Math.abs(dy) }
      } else {
        p0 = start
        p1 = { x: start.x + dx, y: start.y + dy }
      }

      currentPtsRef.current = [p0, p1]
      scheduleRender()
    }
  }, [getPointForPage, activeTool, annotations, redrawPage, eraserRadius, eraserMode, zoom, straightLineMode, selectedAnnId, selectedAnnIds, findAnnotationAt, zoomAtCenter, zoomAtPoint, pencilOnlyMode, scheduleRender,
      measureMode, edgeSnappingEnabled, precisionSnapMode])

  const handlePointerUp = useCallback((e?: React.PointerEvent) => {
    // Clean up touch tracking
    if (e?.pointerType === 'touch') {
      activeTouchIdsRef.current.delete(e.pointerId)
      touchPositionsRef.current.delete(e.pointerId)
      // Pinch commit is now handled by the touchend listener on the
      // scroll container. The pointer event just cleans up tracking.
      // Reset single-finger pan for pencilOnlyMode
      if (pencilOnlyMode && activeTouchIdsRef.current.size === 0) {
        panRef.current = null
        setCanvasCursor(null)
        const tap = pendingTextTap.current
        pendingTextTap.current = null
        if (tap?.pointer === e.pointerId && e.type === 'pointerup' && !pinchActiveRef.current
          && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= 6) {
          if (editingTextIdRef.current) commitTextEditing()
          else {
            const pt = getPointForPage(tap.page, e)
            const hit = activeTool === 'text' ? findTextAnnotationAt(pt, tap.page) : findCalloutAt(pt, tap.page)
            if (hit) enterEditMode(hit.id)
            else createTextBox(tap.page, pt, pt)
          }
          return
        }
      }
    }
    if (!isDrawingRef.current) return
    isDrawingRef.current = false
    canvasSnapshotRef.current = null
    const ap = activePageRef.current

    // Cancel any pending rAF and clear the active canvas
    cancelAnimationFrame(rafIdRef.current)
    rafRunningRef.current = false
    const activeCtx = activeCtxCacheRef.current.get(ap)
    const activeRefs = pageRefsMap.current.get(ap)
    if (activeCtx && activeRefs?.activeCanvas) {
      activeCtx.clearRect(0, 0, activeRefs.activeCanvas.width, activeRefs.activeCanvas.height)
    }

    // Clear alignment snap guides
    if (snapGuidesRef.current.length) {
      clearSnapGuides()
      redrawPage(ap)
    }

    if (rotationDragRef.current) {
      if (annotations !== historyRef.current[historyIdxRef.current]) pushHistory(annotations)
      rotationDragRef.current = null
      return
    }

    // General drag (select tool: moving shapes)
    if (generalDragRef.current) {
      const dragId = generalDragRef.current.annId
      const moved = getAnnotation(dragId)?.points.some((p, i) =>
        p.x !== generalDragRef.current?.origPoints[i]?.x || p.y !== generalDragRef.current?.origPoints[i]?.y)
      if (isOverTrash) {
        // Drag-to-delete: revert position to original, then remove
        const origPts = generalDragRef.current.origPoints
        setAnnotations(prev => ({
          ...prev,
          [ap]: (prev[ap] || []).map(a =>
            a.id === dragId ? { ...a, points: origPts } : a
          ),
        }))
        removeAnnotation(dragId)
        setSelectedAnnId(null)
        addToast({ type: 'info', message: 'Annotation deleted' })
      } else if (moved) {
        pushHistory(annotations)
      }
      generalDragRef.current = null
      setIsDraggingAnn(false)
      setIsOverTrash(false)
      return
    }

    // Rubber band selection: finalize on pointer up
    if (activeTool === 'select' && rubberBandRef.current) {
      const rb = rubberBandRef.current
      const rbLeft = Math.min(rb.startPt.x, rb.currentPt.x)
      const rbTop = Math.min(rb.startPt.y, rb.currentPt.y)
      const rbRight = Math.max(rb.startPt.x, rb.currentPt.x)
      const rbBottom = Math.max(rb.startPt.y, rb.currentPt.y)

      // If drag was very small (< 5px in doc coords), treat as click-to-deselect
      if (Math.abs(rb.currentPt.x - rb.startPt.x) < 5 && Math.abs(rb.currentPt.y - rb.startPt.y) < 5) {
        setSelectedAnnId(null)
        setSelectedAnnIds(new Set())
      } else {
        // Find all visible annotations whose bounding box intersects the rubber band
        const hiddenLayerIds = new Set(layers.filter(l => !l.visible).map(l => l.id))
        const pageAnns = (annotations[ap] || []).filter(a => !a.layerId || !hiddenLayerIds.has(a.layerId))
        const hitIds = new Set<string>()
        for (const ann of pageAnns) {
          const bounds = getAnnotationBounds(ann)
          if (!bounds) continue
          const aLeft = bounds.x
          const aTop = bounds.y
          const aRight = bounds.x + bounds.w
          const aBottom = bounds.y + bounds.h
          // AABB intersection test
          if (rbLeft < aRight && rbRight > aLeft && rbTop < aBottom && rbBottom > aTop) {
            hitIds.add(ann.id)
          }
        }
        if (hitIds.size > 0) {
          setSelectedAnnIds(hitIds)
          setSelectedAnnId([...hitIds][hitIds.size - 1])
        } else {
          setSelectedAnnId(null)
          setSelectedAnnIds(new Set())
        }
      }
      rubberBandRef.current = null
      isDrawingRef.current = false
      setCanvasCursor(null)
      scheduleRender()
      return
    }

    // Select tool: commit text/callout drag or finalize text selection
    if (activeTool === 'select') {
      if (textDragRef.current) {
        const drag = textDragRef.current
        const ann = (annotations[ap] || []).find(a => a.id === drag.annId)
        // Drag-to-delete for text/callout move
        if (isOverTrash && drag.mode === 'move') {
          // Revert to original position then delete
          setAnnotations(prev => ({
            ...prev,
            [ap]: (prev[ap] || []).map(a =>
              a.id === drag.annId ? { ...a, points: [...drag.origPoints], width: drag.origWidth, height: drag.origHeight } : a
            ),
          }))
          removeAnnotation(drag.annId)
          setSelectedAnnId(null)
          addToast({ type: 'info', message: 'Annotation deleted' })
          textDragRef.current = null
          setIsDraggingAnn(false)
          setIsOverTrash(false)
          return
        }
        // Detect click (no significant movement) → enter edit mode for text/callout
        if (ann && drag.mode === 'move' && (ann.type === 'text' || ann.type === 'callout')) {
          const moved = Math.hypot(ann.points[0].x - drag.origPoints[0].x, ann.points[0].y - drag.origPoints[0].y)
          if (moved < 2) {
            // Was a click, not a drag → enter edit mode
            textDragRef.current = null
            setActiveTool(ann.type === 'callout' ? 'callout' : 'text')
            enterEditMode(ann.id)
            setIsDraggingAnn(false)
            setIsOverTrash(false)
            return
          }
        }
        pushHistory(annotations)
        textDragRef.current = null
        setIsDraggingAnn(false)
        setIsOverTrash(false)
        return
      }
      if (selectTextStartRef.current) {
        const rects = selectTextRectsRef.current
        if (rects.length > 0) {
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
          for (const r of rects) {
            if (r.x < minX) minX = r.x
            if (r.y < minY) minY = r.y
            if (r.x + r.w > maxX) maxX = r.x + r.w
            if (r.y + r.h > maxY) maxY = r.y + r.h
          }
          const selRotation = pageRotationsRef.current[ap] || 0
          const cacheKey = `${ap}_${selRotation}`
          const allItems = textItemsCacheRef.current[cacheKey] || []
          const rectSet = new Set(rects.map(r => `${r.x},${r.y},${r.w},${r.h}`))
          const matchedItems = allItems.filter(item =>
            item.width > 0 && rectSet.has(`${item.x},${item.y},${item.width},${item.height}`)
          )
          const docPos = { x: (minX + maxX) / 2, y: minY }
          setSelectTextToolbar({ rects: [...rects], items: matchedItems, docPos })
        }
        selectTextStartRef.current = null
        selectTextRectsRef.current = []
        redrawPage(ap)
        return
      }
      return
    }

    if (activeTool === 'text' || activeTool === 'callout') {
      const drag = textDragRef.current
      if (drag) {
        const ann = getAnnotation(drag.annId)
        textDragRef.current = null
        setCanvasCursor(null)
        if (ann && drag.mode === 'move' && Math.hypot(ann.points[0].x - drag.origPoints[0].x,
          ann.points[0].y - drag.origPoints[0].y) * zoomRef.current < 4) {
          enterEditMode(drag.annId)
        } else if (ann) pushHistory(annotations)
        return
      }
      const [start, end = start] = currentPtsRef.current
      currentPtsRef.current = []
      const dims = pageDimsMap.current.get(ap)
      if (!start || !dims || e?.type === 'pointercancel') return
      createTextBox(ap, start, end)
      return
    }

    if (activeTool === 'eraser') {
      const mods = eraserModsRef.current
      if (mods.removed.size > 0 || mods.added.length > 0) {
        const pageAnns = annotations[ap] || []
        const surviving = pageAnns.filter(a => !mods.removed.has(a.id))
        const next = { ...annotations, [ap]: [...surviving, ...mods.added] }
        setAnnotations(next)
        pushHistory(next)
      }
      eraserModsRef.current = { removed: new Set(), added: [] }
      return
    }

    // OCR Region: finalize selection and run OCR
    if (activeTool === 'ocrRegion') {
      const region = ocrRegionPreviewRef.current
      ocrRegionStartRef.current = null
      isDrawingRef.current = false
      if (!region || region.w < 10 || region.h < 10 || !pdfFile) {
        ocrRegionPreviewRef.current = null
        redrawPage(ap)
        return
      }
      // Run OCR on the selected region
      const scanRegion = { ...region }
      const scanPage = ap
      setOcrRegionScanning(true)
      ;(async () => {
        try {
          const rotation = pageRotations[scanPage] || 0
          const canvas = document.createElement('canvas')
          await renderPageToCanvas(pdfFile, scanPage, canvas, 2.0, rotation)
          const result = await recognizeCanvasWithTesseract(canvas, 'eng', scanPage, 2.0, {
            rectangle: { left: Math.round(scanRegion.x * 2), top: Math.round(scanRegion.y * 2), width: Math.round(scanRegion.w * 2), height: Math.round(scanRegion.h * 2) },
          })
          canvas.width = 0
          canvas.height = 0
          const text = result.text.trim()
          if (text) {
            setOcrRegionResult({ text, pageNum: scanPage, rect: scanRegion })
          } else {
            addToast({ type: 'warning', message: 'No text detected in selected region' })
            ocrRegionPreviewRef.current = null
            redrawPage(scanPage)
          }
        } catch {
          addToast({ type: 'error', message: 'OCR scan failed' })
          ocrRegionPreviewRef.current = null
          redrawPage(scanPage)
        } finally {
          setOcrRegionScanning(false)
        }
      })()
      return
    }

    // Crop tool: finalize crop region
    if (activeTool === 'crop') {
      if (cropDrawRef.current && currentPtsRef.current.length >= 2) {
        const cpts = currentPtsRef.current
        const x = Math.min(cpts[0].x, cpts[1].x)
        const y = Math.min(cpts[0].y, cpts[1].y)
        const w = Math.abs(cpts[1].x - cpts[0].x)
        const h = Math.abs(cpts[1].y - cpts[0].y)
        if (w > 5 && h > 5) {
          setCropRegions(prev => ({ ...prev, [ap]: { x, y, w, h } }))
        }
      }
      cropDrawRef.current = null
      currentPtsRef.current = []
      redrawPage(ap)
      return
    }

    // Text highlight / strikethrough: create annotation from preview rects
    if (activeTool === 'textHighlight' || activeTool === 'textStrikethrough') {
      const newRects = textHighlightPreviewRectsRef.current
      if (newRects.length > 0) {
        const isStrikethrough = activeTool === 'textStrikethrough'
        // Check for overlapping highlight of the same color to merge with
        const pageAnns = annotations[ap] || []
        const existingHighlight = pageAnns.find(a =>
          a.type === 'highlighter' && a.color === color && a.rects && a.rects.length > 0 &&
          (isStrikethrough ? a.strikethrough === true : !a.strikethrough) &&
          rectsOverlap(a.rects, newRects)
        )
        if (existingHighlight) {
          updateAnnotation(existingHighlight.id, {
            rects: [...(existingHighlight.rects || []), ...newRects],
          })
        } else {
          const ann: Annotation = {
            id: genId(),
            createdAt: Date.now(),
            type: 'highlighter',
            points: [{ x: 0, y: 0 }],
            color,
            strokeWidth: 0,
            opacity: isStrikethrough ? 1 : 0.4,
            fontSize,
            rects: [...newRects],
            strikethrough: isStrikethrough || undefined,
          }
          commitAnnotation(ann)
        }
      }
      textHighlightStartRef.current = null
      textHighlightPreviewRectsRef.current = []
      redrawPage(ap)
      return
    }

    const pts = currentPtsRef.current
    if (pts.length < 2) {
      currentPtsRef.current = []
      redrawPage(ap)
      return
    }

    const isHL = activeTool === 'highlighter'
    const isPencilOrHL = activeTool === 'pencil' || isHL

    const finalPts = pts
    const ann: Annotation = {
      id: genId(),
      createdAt: Date.now(),
      type: activeTool as Exclude<ToolType, 'select' | 'eraser' | 'measure' | 'textHighlight' | 'textStrikethrough' | 'crop' | 'note'>,
      points: finalPts,
      color,
      strokeWidth: strokeWidth,
      opacity: isHL ? 0.4 : opacity / 100,
      fontSize,
      ...(fillColor && (activeTool === 'rectangle' || activeTool === 'circle' || activeTool === 'cloud' || activeTool === 'polygon') ? { fillColor } : {}),
      ...(cornerRadius > 0 && activeTool === 'rectangle' ? { cornerRadius } : {}),
      ...(dashPattern !== 'solid' ? { dashPattern } : {}),
      ...(arrowStart && activeTool === 'arrow' ? { arrowStart: true } : {}),
      ...(isPencilOrHL && currentPressureRef.current.length > 0 ? { pressure: currentPressureRef.current } : {}),
      ...(activeLayerId !== 'default' ? { layerId: activeLayerId } : {}),
    }
    currentPtsRef.current = []
    currentPressureRef.current = []
    commitAnnotation(ann)

    // Auto-select shapes/arrows/lines after drawing; skip pencil & highlighter
    if (activeTool !== 'pencil' && activeTool !== 'highlighter') {
      setSelectedAnnId(ann.id)
    }
  }, [activeTool, color, strokeWidth, opacity, fontSize, fillColor, cornerRadius, dashPattern, arrowStart, commitAnnotation,
      pushHistory, redrawPage, annotations, getAnnotation, updateAnnotation, selectedAnnId, addToast, getActiveCtx, pencilOnlyMode,
      fontFamily, bold, italic, underline, strikethrough, textAlign, superscript, subscript, listType, textBgColor, lineSpacing,
      activeLayerId, layers, pageRotations, enterEditMode, isOverTrash, createTextBox, getPointForPage,
      commitTextEditing, findTextAnnotationAt, findCalloutAt])

  // ── Comment & Sticky Note Management ─────────────────

  const handleAddComment = useCallback((annotationId: string, text: string, parentId?: string) => {
    const profile = userProfileRef.current
    if (!profile || !text.trim()) return
    const newComment: CommentType = {
      id: genId(),
      authorName: profile.name,
      authorInitials: profile.initials,
      timestamp: Date.now(),
      text: text.trim(),
      parentId,
    }
    setCommentThreads(prev => {
      const existing = prev.find(t => t.annotationId === annotationId)
      if (existing) {
        return prev.map(t => t.annotationId === annotationId
          ? { ...t, comments: [...t.comments, newComment] }
          : t)
      }
      return [...prev, { annotationId, comments: [newComment], status: 'open' as CommentStatus }]
    })
  }, [])

  const handleStatusChange = useCallback((annotationId: string, status: CommentStatus) => {
    setCommentThreads(prev => {
      const existing = prev.find(t => t.annotationId === annotationId)
      if (existing) {
        return prev.map(t => t.annotationId === annotationId ? { ...t, status } : t)
      }
      return [...prev, { annotationId, comments: [], status }]
    })
  }, [])

  const handleSelectThread = useCallback((annotationId: string, page: number) => {
    // Navigate to page and open chat bubble
    setCurrentPage(page)
    const scrollContainer = scrollRef.current
    if (scrollContainer) {
      const pageContainer = scrollContainer.querySelector(`[data-page="${page}"]`)
      if (pageContainer) {
        pageContainer.scrollIntoView({ behavior: 'instant', block: 'center' })
      }
    }
    // Find the annotation/sticky note position to anchor the chat bubble
    const pageAnns = annotations[page] ?? []
    const ann = pageAnns.find(a => a.id === annotationId)
    if (ann && ann.points.length > 0) {
      const refs = pageRefsMap.current.get(page)
      if (refs) {
        const rect = refs.annCanvas.getBoundingClientRect()
        const screenX = rect.left + ann.points[0].x * zoom
        const screenY = rect.top + ann.points[0].y * zoom
        setChatBubbleTarget({ annotationId, position: { x: screenX, y: screenY } })
      }
    }
    // Check sticky notes
    const pageStickyNotes = stickyNotes[page] ?? []
    const note = pageStickyNotes.find(n => n.id === annotationId)
    if (note) {
      const refs = pageRefsMap.current.get(page)
      if (refs) {
        const rect = refs.annCanvas.getBoundingClientRect()
        const screenX = rect.left + note.point.x * zoom
        const screenY = rect.top + note.point.y * zoom
        setChatBubbleTarget({ annotationId, position: { x: screenX, y: screenY } })
      }
    }
    setCommentsPanelOpen(false)
  }, [annotations, stickyNotes, zoom])

  // ── Export annotated PDF (extracted to exportPdf.ts) ──

  const handleExport = useCallback(async () => {
    if (!pdfFile) return
    if (editingTextId) commitTextEditing()
    // Show export summary toast
    const annCount = Object.values(annotations).reduce((s, a) => s + a.length, 0)
    const pagesWithAnns = Object.keys(annotations).filter(k => annotations[Number(k)]?.length > 0).length
    if (annCount > 0) {
      addToast({ type: 'info', message: `Exporting ${annCount} annotation${annCount !== 1 ? 's' : ''} across ${pagesWithAnns} page${pagesWithAnns !== 1 ? 's' : ''}`, duration: 2000 })
    }
    await exportAnnotatedPdf({
      pdfFile, annotations, layers, pageRotations, measurements, polyMeasurements, countGroups, calibration,
      cropRegions, setIsExporting, setExportError, addToast,
    })
  }, [pdfFile, annotations, layers, pageRotations, editingTextId, commitTextEditing, measurements, polyMeasurements, countGroups, calibration, cropRegions, addToast])

  const handlePrint = async () => {
    if (!pdfFile || isPrinting) return
    setIsPrinting(true)
    try {
      await printAnnotatedPDF(pdfFile, pageRotations, async (page, canvas, scale) => {
        // Unvisited pages may contain image stamps that have not decoded yet.
        for (const ann of annotations[page] ?? []) {
          if (ann.type !== 'imageStamp' || !ann.imageDataUrl) continue
          let image = imageStampCacheRef.current.get(ann.id)
          if (!image) {
            image = new Image()
            image.src = ann.imageDataUrl
            imageStampCacheRef.current.set(ann.id, image)
          }
          await image.decode()
        }
        paintOverlay(page, { canvas, scale })
      })
    } catch (err) {
      addToast({ type: 'error', message: err instanceof Error ? err.message : 'Print failed' })
    } finally {
      setIsPrinting(false)
    }
  }

  // ── Save / Load progress (JSON sidecar) ──────────────

  const progressFileInputRef = useRef<HTMLInputElement>(null)

  const handleSaveProgress = useCallback(async () => {
    if (!pdfFile) return
    const data = {
      version: 1,
      fileName: pdfFile.name,
      savedAt: new Date().toISOString(),
      annotations,
      measurements,
      polyMeasurements,
      countGroups,
      commentThreads,
      stickyNotes,
      calibration,
      pageRotations,
      layers,
    }
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const baseName = pdfFile.name.replace(/\.pdf$/i, '')
    const result = await saveWithPicker(blob, `${baseName}-annotations.json`, {
      description: 'JSON annotation file',
      accept: { 'application/json': ['.json'] },
    })
    if (result === 'fallback') {
      downloadBlob(blob, `${baseName}-annotations.json`)
    }
    if (result !== 'cancelled') {
      addToast({ type: 'success', message: 'Progress saved' })
    }
  }, [pdfFile, annotations, measurements, polyMeasurements, countGroups, commentThreads, stickyNotes, calibration, pageRotations, layers, addToast])

  const handleLoadProgress = useCallback((file: File) => {
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result as string) as {
          version: number
          annotations?: Record<number, Annotation[]>
          measurements?: Record<number, Measurement[]>
          polyMeasurements?: Record<number, PolyMeasurement[]>
          countGroups?: Record<number, CountGroup[]>
          commentThreads?: CommentThread[]
          stickyNotes?: Record<number, StickyNote[]>
          calibration?: CalibrationState
          pageRotations?: Record<number, number>
          layers?: AnnotationLayer[]
        }
        if (data.version !== 1) {
          addToast({ type: 'error', message: 'Unsupported progress file version' })
          return
        }
        if (data.annotations) { setAnnotations(data.annotations); pushHistory(data.annotations) }
        if (data.measurements) setMeasurements(data.measurements)
        if (data.polyMeasurements) setPolyMeasurements(data.polyMeasurements)
        if (data.countGroups) setCountGroups(data.countGroups)
        if (data.commentThreads) setCommentThreads(data.commentThreads)
        if (data.stickyNotes) setStickyNotes(data.stickyNotes)
        if (data.calibration) setCalibration(data.calibration)
        if (data.pageRotations) setPageRotations(data.pageRotations)
        if (data.layers) { setLayers(data.layers); setActiveLayerId(data.layers[0]?.id ?? 'default') }
        addToast({ type: 'success', message: 'Progress loaded' })
      } catch {
        addToast({ type: 'error', message: 'Failed to parse progress file' })
      }
    }
    reader.readAsText(file)
  }, [addToast, pushHistory, redrawAll])

  // ── Reset ────────────────────────────────────────────

  const handleReset = useCallback(() => {
    if (!confirm('Discard all annotations and start over?')) return
    ++loadIdRef.current
    ocrAbortRef.current?.abort()
    for (const page of pageRefsMap.current.keys()) releasePageResources(page)
    pageRefsMap.current.clear()
    pageDimsMap.current.clear()
    imageStampCacheRef.current.clear()
    tileRenderQueueRef.current = []
    clearSession()
    if (pdfFileRef.current) removePDFFromCache(pdfFileRef.current.id)
    setPdfFile(null)
    setFindOpen(false)
    setFindQuery('')
    setFindCommittedQuery('')
    setFindMatches([])
    textItemsCacheRef.current = {}
    setAnnotations({})
    historyRef.current = [{}]
    historyIdxRef.current = 0
    setCurrentPage(1)
    setZoom(1.0)
    setThumbnails({})
    setSidebarOpen(false)
    setSelectedThumbPage(null)
    loadingThumbs.current.clear()
    setPageRotations({})
    setSelectedAnnId(null)
    setEditingTextId(null)
    editingTextIdRef.current = null
    setMeasurements({})
    setCalibration({ pixelsPerUnit: null, unit: 'in' })
    setCalibrateModalOpen(false)
    setCalibrateMeasureId(null)
    setSelectedMeasureId(null)
    measureStartRef.current = null
    measurePreviewRef.current = null
    polyPointsRef.current = []
    polyPreviewRef.current = null
    setPolyMeasurements({})
    setCountGroups({})
    setActiveCountGroup(null)
    setMeasureMode('distance')
    setMeasureDropdownOpen(false)
    setCropRegions({})
    setCommentThreads([])
    setStickyNotes({})
    setChatBubbleTarget(null)
    setCommentsPanelOpen(false)
    setExportModalOpen(false)
    setEmailModalOpen(false)
    setLayers([{ id: 'default', name: 'Default', visible: true, color: '#6B7280' }])
    setActiveLayerId('default')
    setLayersPanelOpen(false)
    setSelectedAnnIds(new Set())
  }, [])

  // ── Render ───────────────────────────────────────────

  const onPageDown = useStableCallback(handlePointerDown)
  const onPageMove = useStableCallback(handlePointerMove)
  const onPageUp = useStableCallback(handlePointerUp)
  const onPageMenu = useStableCallback((e: React.MouseEvent, pageNum: number) => {
    e.preventDefault()
    const ann = findAnnotationAt(getPointForPage(pageNum, e), pageNum)
    if (!ann) return
    activePageRef.current = pageNum
    setSelectedAnnId(ann.id)
    const x = Math.min(e.clientX, window.innerWidth - 176)
    const y = Math.min(e.clientY, window.innerHeight - 348)
    setContextMenu({ x, y, annId: ann.id, pageNum })
  })
  const onPageLeave = useStableCallback((pageNum: number) => {
    if (activeTool === 'eraser' && eraserCursorDivRef.current) {
      eraserCursorDivRef.current.style.display = 'none'
      if (eraserHoverIdsRef.current.size) {
        eraserHoverIdsRef.current.clear()
        redrawPage(pageNum)
      }
    }
  })

  // Reconcile page nodes only when document geometry changes.
  const pageStack = useMemo(() => Array.from({ length: pdfFile?.pageCount ?? 0 }, (_, index) => {
    const pageNum = index + 1
    const dims = pageDimsMap.current.get(pageNum)
    return (
      <div
        key={pageNum}
        data-page={pageNum}
        className="relative bg-white"
        style={dims ? { width: dims.width, height: dims.height } : undefined}
        ref={el => {
          if (el) {
            const existing = pageRefsMap.current.get(pageNum)
            if (!existing || existing.container !== el) {
              const pdfCanvas = el.querySelector<HTMLCanvasElement>('canvas.pdf-canvas')
              const annCanvas = el.querySelector<HTMLCanvasElement>('canvas.ann-canvas')
              const activeCanvas = el.querySelector<HTMLCanvasElement>('canvas.active-canvas')
              if (pdfCanvas && annCanvas && activeCanvas) {
                pageRefsMap.current.set(pageNum, { pdfCanvas, annCanvas, activeCanvas, container: el })
              }
            }
          }
        }}
      >
        <canvas
          className="pdf-canvas block"
          width={0}
          height={0}
        />
        <canvas
          className="ann-canvas absolute top-0 left-0"
          width={0}
          height={0}
        />
        <canvas
          className="active-canvas absolute top-0 left-0"
          width={0}
          height={0}
          style={{ touchAction: 'none', cursor: 'inherit' }}
          onPointerDown={e => onPageDown(e, pageNum)}
          onPointerMove={e => onPageMove(e, pageNum)}
          onPointerUp={onPageUp}
          onPointerCancel={onPageUp}
          onContextMenu={e => onPageMenu(e, pageNum)}
          onMouseLeave={() => onPageLeave(pageNum)}
        />
        {/* Eraser circle cursor rendered as fixed overlay at root level */}
      </div>
    )
  }), [pdfFile, dimsReady, onPageDown, onPageMove, onPageUp, onPageMenu, onPageLeave])

  const totalPageHeight = useMemo(() => {
    let height = 0
    for (const dims of pageDimsMap.current.values()) height += dims.height
    return height
  }, [pdfFile, dimsReady])

  if (!pdfFile) {
    const savedSession = loadSession()
    return (
      <div className="h-full flex flex-col gap-4">
        {savedSession && (
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-blue-500/10 border border-blue-500/20">
            <p className="text-sm text-blue-300 flex-1">
              Previous session found. Re-select <strong>{savedSession.file.fileName}</strong> to restore your annotations.
            </p>
            <button
              onClick={() => { clearSession(); forceRender(v => v + 1) }}
              className="p-1 rounded text-blue-400/60 hover:text-blue-400 transition-colors"
              aria-label="Dismiss session banner"
            >
              <X size={14} />
            </button>
          </div>
        )}
        {loadingFile ? (
          <div role="status" className="flex flex-1 items-center justify-center gap-3 text-sm">
            <span className="h-5 w-5 rounded-full border-2 border-teal-500 border-t-transparent animate-spin" />
            Opening PDF…
          </div>
        ) : <FileDropZone
          onFiles={handleFiles}
          accept="application/pdf"
          multiple={false}
          label="Drop a PDF file here"
          description="Annotate with pencil, shapes, text & more"
          className="h-full"
        />}
        {loadError && (
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/20">
            <p className="text-sm text-red-400 flex-1">{loadError}</p>
            <button
              onClick={() => setLoadError(null)}
              className="p-1 rounded text-red-400/60 hover:text-red-400 transition-colors"
              aria-label="Dismiss error"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
    )
  }

  const zoomPct = Math.round(zoom * 100)
  const activeDrawDef = DRAW_TOOLS.find(s => s.type === activeTool) || DRAW_TOOLS.find(s => s.type === activeDraw)!
  const ActiveDrawIcon = activeDrawDef.icon
  // A fixed screen gap would scale during a pinch and reset on release.
  // Keep this in page units on touch so even distant pages stay anchored.
  const unscaledPageGap = isTouchDevice ? 16 : PAGE_GAP_PX / Math.max(zoom, 0.01)

  // Helper: select a tool inside the drawer and auto-close if not pinned
  const selectToolInDrawer = (action: () => void): void => {
    action()
    if (!drawerPinned) setDrawerOpen(false)
  }

  // Natural (unscaled) layout dimensions of the inner transform child.
  // These are stable across zoom changes because `transform: scale()` doesn't
  // affect layout — the transform child's layout width/height always equal
  // the unscaled doc dimensions.
  const naturalW = maxCanvasWidthRef.current
  const naturalH = totalPageHeight + Math.max(0, pdfFile.pageCount - 1) * unscaledPageGap
  // Scaled layout wrapper dimensions. The zoom layout wrapper has an
  // EXPLICIT size at the scaled value so the scroll container measures in
  // scaled units (matching what `scrollLeft`/`scrollTop` must represent for
  // pinch anchor math to work). The transform child sits absolutely inside
  // with the unscaled natural width and `transform: scale(zoom)`.
  const innerScaledW = pdfFile && naturalW > 0 ? naturalW * zoom : 0
  const innerScaledH = pdfFile && naturalH > 0 ? naturalH * zoom : 0

  // Get the editing text annotation for textarea overlay
  const editingAnn = editingTextId ? getAnnotation(editingTextId, annPageMap.get(editingTextId)) : null
  const selectedAnn = selectedAnnId ? getAnnotation(selectedAnnId, annPageMap.get(selectedAnnId)) : null
  const isTextAnnSelected = selectedAnn && (selectedAnn.type === 'text' || selectedAnn.type === 'callout')
  const isShapeAnnSelected = selectedAnn && !isTextAnnSelected

  // Properties bar context
  const showPropsForTool = activeTool !== 'select' && activeTool !== 'eraser' && activeTool !== 'measure' && activeTool !== 'stamp' && activeTool !== 'imageStamp' && activeTool !== 'crop' && activeTool !== 'note' && activeTool !== 'ocrRegion'
  const showPropsForSelection = activeTool === 'select' && selectedAnn
  const textTarget = editingAnn ?? (isTextAnnSelected ? selectedAnn : null)
  const textPage = textTarget ? findAnnotationPage(textTarget.id) : null
  const showTextProps = !!textTarget || isTextTool
  const isCallout = (textTarget?.type ?? activeTool) === 'callout'
  const textFormat = textTarget ?? {
    color, fontSize, fontFamily, bold, italic, underline, strikethrough, textAlign,
    superscript, subscript, listType, opacity: opacity / 100, lineHeight: lineSpacing,
    borderColor: calloutBorder, backgroundColor: isCallout ? calloutFill : textBgColor ?? undefined,
  }
  const applyFormat = (patch: Partial<Annotation>) => {
    if (patch.color) { setColor(patch.color); addRecentColor(patch.color) }
    if (patch.borderColor) setCalloutBorder(patch.borderColor)
    if ('backgroundColor' in patch) {
      if (isCallout) setCalloutFill(patch.backgroundColor)
      else setTextBgColor(patch.backgroundColor ?? null)
    }
    if (patch.opacity !== undefined) setOpacity(Math.round(patch.opacity * 100))
    if (patch.fontFamily) setFontFamily(patch.fontFamily)
    if (patch.fontSize) setFontSize(patch.fontSize)
    if (patch.lineHeight) setLineSpacing(patch.lineHeight)
    if (patch.textAlign) setTextAlign(patch.textAlign)
    if (patch.listType) setListType(patch.listType)
    if (patch.bold !== undefined) setBold(patch.bold)
    if (patch.italic !== undefined) setItalic(patch.italic)
    if (patch.underline !== undefined) setUnderline(patch.underline)
    if (patch.strikethrough !== undefined) setStrikethrough(patch.strikethrough)
    if (patch.superscript !== undefined) setSuperscript(patch.superscript)
    if (patch.subscript !== undefined) setSubscript(patch.subscript)
    if (textTarget && textPage) {
      // Legacy callouts used one color. Preserve their current border on the first text color change.
      if (isCallout && patch.color && !textTarget.borderColor) patch.borderColor = textTarget.color
      updateAnnotation(textTarget.id, patch, textPage)
    }
  }
  const addArrow = () => {
    const dims = textPage && pageDimsMap.current.get(textPage)
    if (!textTarget || !dims || !textPage) return
    const arrows = [...(textTarget.arrows ?? []), nextArrow(textTarget, dims)]
    updateAnnotation(textTarget.id, { arrows }, textPage)
    setSelectedArrowIdx(arrows.length - 1)
  }
  const removeArrow = (index: number) => {
    if (!textTarget || !textPage) return
    updateAnnotation(textTarget.id, { arrows: textTarget.arrows?.filter((_, i) => i !== index) }, textPage)
    setSelectedArrowIdx(null)
  }
  const moveArrows = (points: Point[], final: boolean) => {
    const dims = textPage && pageDimsMap.current.get(textPage)
    if (!textPage || !textTarget || !dims) return
    const arrows = points.map(p => ({
      x: Math.max(0, Math.min(dims.width, p.x)), y: Math.max(0, Math.min(dims.height, p.y)),
    }))
    const update = final ? updateAnnotation : updateAnnotationSilent
    update(textTarget.id, { arrows }, textPage)
  }
  const textTools = (drawer: boolean) => TEXT_TOOLS.map(({ type, label, icon: Icon }) => {
    const full = drawer || toolbarExpanded
    const choose = () => { setActiveTool(type); setActiveText(type) }
    return <button key={type} type="button" title={label} aria-label={label} aria-pressed={activeTool === type}
      onClick={() => drawer ? selectToolInDrawer(choose) : choose()}
      className={`flex items-center rounded-lg transition-colors ${full ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'}
        ${activeTool === type ? 'bg-[#14B8A6]/15 text-[#5EEAD4] ring-1 ring-inset ring-[#14B8A6]/30' : 'text-white/65 hover:text-white hover:bg-white/[0.06]'}`}>
      <Icon size={full ? 15 : 16} />
      {full && <><span className="text-xs">{type === 'text' ? 'Text' : 'Callout'}</span>
        <span className="ml-auto text-[10px] opacity-60">{type === 'text' ? 'T' : 'O'}</span></>}
    </button>
  })

  const textField = editingAnn && textPage && (
    <textarea data-text-controls key={editingAnn.id} ref={textareaRef}
      aria-label={isCallout ? 'Callout text' : 'Text box'}
      className={isMobile ? '' : 'mt-text-editor'}
      placeholder={isCallout ? 'Type a callout…' : 'Type here…'}
      value={editingAnn.text ?? ''}
      onChange={e => updateAnnotation(editingAnn.id, { text: e.target.value }, textPage)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
          e.preventDefault()
          e.stopPropagation()
          commitTextEditing()
        }
      }}
      style={isMobile ? undefined : {
        '--ring': `${1.5 / zoom}px`,
        left: editingAnn.points[0].x, top: editingAnn.points[0].y,
        width: editingAnn.width, height: editingAnn.height,
        fontSize: (editingAnn.fontSize ?? 16) * (editingAnn.superscript || editingAnn.subscript ? 0.6 : 1),
        fontFamily: `"${editingAnn.fontFamily ?? 'Arial'}", sans-serif`,
        fontWeight: editingAnn.bold ? 'bold' : 'normal',
        fontStyle: editingAnn.italic ? 'italic' : 'normal',
        textDecoration: [editingAnn.underline && 'underline', editingAnn.strikethrough && 'line-through'].filter(Boolean).join(' ') || 'none',
        textAlign: editingAnn.textAlign ?? 'left', color: editingAnn.color,
        backgroundColor: isCallout ? editingAnn.backgroundColor ?? '#ffffff' : 'transparent',
        lineHeight: String(editingAnn.lineHeight ?? 1.3), letterSpacing: 0, opacity: editingAnn.opacity,
        padding: isCallout ? 4 : 0, transform: editingAnn.rotation ? `rotate(${editingAnn.rotation}deg)` : undefined,
      } as React.CSSProperties} />
  )
  const showStrokeWidth = (isShapeAnnSelected && activeTool === 'select') ||
    (activeTool !== 'select' && activeTool !== 'text' && activeTool !== 'callout' && activeTool !== 'eraser' && activeTool !== 'measure' && activeTool !== 'textHighlight' && activeTool !== 'textStrikethrough' && activeTool !== 'stamp' && activeTool !== 'imageStamp' && activeTool !== 'crop' && activeTool !== 'note' && activeTool !== 'ocrRegion')
  const showOpacity = showPropsForTool || (activeTool === 'select' && selectedAnn != null)
  const showColorPicker = showPropsForTool || showPropsForSelection
  const showEraserControls = activeTool === 'eraser'
  const showMeasureControls = activeTool === 'measure'
  const showCropControls = activeTool === 'crop'

  return (
    <div className="h-full flex flex-col">
      {/* ── Mobile peek bar ─────────────────────────── */}
      {isMobile && (
        <MobilePeekBar
          activeTool={activeTool}
          pageCount={pdfFile.pageCount}
          currentPage={currentPage}
          onOpenThumbs={() => setMobileThumbSheetOpen(true)}
          onOpenDrawer={() => setDrawerOpen(true)}
          onOpenTopOverlay={() => setMobileTopOverlayOpen(true)}
          onSelectTool={(tool: MobileCoreTool) => {
            if (tool === 'pencil') { setActiveTool('pencil'); setActiveDraw('pencil') }
            else if (tool === 'highlighter') { setActiveTool('highlighter'); setActiveHighlight('highlighter') }
            else if (tool === 'text' || tool === 'callout') { setActiveTool(tool); setActiveText(tool) }
            else setActiveTool(tool)
          }}
          onLongPressTool={(tool, x, y) => {
            // Also select the tool when long-pressing so the popover reflects
            // the currently-active one.
            if (tool === 'pencil') { setActiveTool('pencil'); setActiveDraw('pencil') }
            else if (tool === 'highlighter') { setActiveTool('highlighter'); setActiveHighlight('highlighter') }
            else if (tool === 'text' || tool === 'callout') { setActiveTool(tool); setActiveText(tool) }
            else setActiveTool(tool)
            setMobileLongPressPopover({ tool, x, y })
          }}
        />
      )}

      {/* ── Top Bar: Zoom + Export only ── */}
      {/* Hidden on mobile (peek bar replaces it) AND in focus mode (only
          the document + right drawer + corner exit button are visible). */}
      {!isMobile && !focusMode && (
      <div className="flex items-center gap-1 px-3 py-1 border-b border-white/[0.06] flex-shrink-0">
        {/* Sidebar toggle */}
        {pdfFile.pageCount > 1 && (
          <>
            <button onClick={() => setSidebarOpen(o => !o)} title="Page thumbnails" aria-label="Toggle page thumbnails"
              className={`p-1 rounded-lg transition-colors ${
                sidebarOpen ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30' : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
              }`}>
              <PanelLeft size={14} />
            </button>
            <div className="w-px h-5 bg-white/[0.08]" />
          </>
        )}

        {/* Zoom */}
        <button onClick={() => zoomAtCenter(Math.round(Math.max(0.25, zoom - 0.25) * 100) / 100)} title="Zoom out"
          className="p-1 rounded-lg text-white/50 hover:text-white hover:bg-white/[0.06]">
          <ZoomOut size={14} />
        </button>
        <div ref={zoomDropdownRef} className="relative">
          <button onClick={() => setZoomDropdownOpen(o => !o)} title="Zoom presets"
            className="text-[11px] text-white/50 hover:text-white w-10 text-center rounded-lg py-0.5 hover:bg-white/[0.06] transition-colors">
            {zoomPct}%
          </button>
          {zoomDropdownOpen && (
            <div className="absolute top-full left-1/2 -translate-x-1/2 mt-1 bg-[#001a24] border border-white/[0.1] rounded-lg shadow-lg z-50 py-1 min-w-[120px]">
              {ZOOM_PRESETS.map(z => (
                <button key={z} onClick={() => { zoomAtCenter(z); setZoomDropdownOpen(false) }}
                  className={`w-full text-left px-3 py-1.5 text-xs transition-colors ${
                    Math.abs(zoom - z) < 0.01 ? 'bg-[#14B8A6]/20 text-[#14B8A6]' : 'text-white/60 hover:text-white hover:bg-white/[0.06]'
                  }`}>
                  {Math.round(z * 100)}%
                </button>
              ))}
              <div className="h-px bg-white/[0.08] my-1" />
              <button onClick={() => { fitToWindow(); setZoomDropdownOpen(false) }}
                className="w-full text-left px-3 py-1.5 text-xs text-white/60 hover:text-white hover:bg-white/[0.06]">
                Fit Page
              </button>
            </div>
          )}
        </div>
        <button onClick={() => zoomAtCenter(Math.round(Math.min(4.0, zoom + 0.25) * 100) / 100)} title="Zoom in"
          className="p-1 rounded-lg text-white/50 hover:text-white hover:bg-white/[0.06]">
          <ZoomIn size={14} />
        </button>
        <button onClick={fitToWindow} title="Fit to window (F)"
          className="p-1 rounded-lg text-white/50 hover:text-white hover:bg-white/[0.06]">
          <Maximize size={14} />
        </button>
        <button
          onClick={() => {
            const next = !focusMode
            setFocusMode(next)
            if (next && document.documentElement.requestFullscreen) {
              document.documentElement.requestFullscreen().catch(() => {})
            } else if (!next && document.fullscreenElement) {
              document.exitFullscreen().catch(() => {})
            }
          }}
          title={focusMode ? 'Exit focus mode (Shift+F)' : 'Focus mode (Shift+F)'}
          className={`p-1 rounded-lg transition-colors ${
            focusMode ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30' : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
          }`}
        >
          {focusMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>

        {/* Page jump input */}
        {pdfFile.pageCount > 1 && (
          <div className="flex items-center gap-0.5 ml-1">
            {pageInputActive ? (
              <input
                type="number" min={1} max={pdfFile.pageCount}
                defaultValue={currentPage} autoFocus
                className="w-14 text-center text-xs bg-white/[0.06] border border-white/20 rounded px-1 py-0.5 text-white outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                onBlur={e => { navigateToPage(Math.max(1, Math.min(pdfFile.pageCount, Number(e.target.value)))); setPageInputActive(false) }}
                onKeyDown={e => {
                  if (e.key === 'Enter') { navigateToPage(Math.max(1, Math.min(pdfFile.pageCount, Number(e.currentTarget.value)))); setPageInputActive(false) }
                  if (e.key === 'Escape') setPageInputActive(false)
                }}
              />
            ) : (
              <button onClick={() => setPageInputActive(true)} className="text-xs text-white/40 hover:text-white/80 tabular-nums px-1 rounded hover:bg-white/[0.06]">
                {currentPage} / {pdfFile.pageCount}
              </button>
            )}
          </div>
        )}

        <div className="flex-1" />

        {/* Find button — stays visible with label */}
        <button onClick={() => { setFindOpen(o => !o); setTimeout(() => findInputRef.current?.focus(), 50) }} title="Find text (Ctrl+F)"
          className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs transition-colors ${findOpen ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30' : 'text-white/50 hover:text-white/80 hover:bg-white/[0.06]'}`}>
          <Search size={14} />
          <span>Find</span>
        </button>

        {/* More dropdown — replaces icon-only buttons */}
        <div className="relative" ref={moreMenuRef}>
          <button onClick={() => setMoreMenuOpen(o => !o)} title="More tools"
            className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs transition-colors ${
              moreMenuOpen ? 'bg-white/[0.1] text-white' : 'text-white/50 hover:text-white/80 hover:bg-white/[0.06]'
            }`}>
            <MoreHorizontal size={14} />
            <span>More</span>
            <ChevronDown size={10} className={`transition-transform ${moreMenuOpen ? 'rotate-180' : ''}`} />
          </button>

          {moreMenuOpen && (
            <div className="absolute top-full right-0 mt-1 w-52 bg-[#0a1929] border border-white/[0.1] rounded-xl shadow-2xl py-1.5 z-50">
              <button onClick={() => { setAnnListOpen(o => !o); setMoreMenuOpen(false) }}
                className="w-full flex items-center gap-3 px-4 py-2 text-[13px] text-white/80 hover:bg-white/[0.06] transition-colors">
                <List size={15} className="text-white/40 shrink-0" />
                <span>Annotation List</span>
                {totalAnnotationCount > 0 && (
                  <span className="ml-auto min-w-[18px] h-[18px] bg-[#14B8A6] rounded-full text-[9px] text-white font-bold flex items-center justify-center px-1">
                    {totalAnnotationCount > 99 ? '99+' : totalAnnotationCount}
                  </span>
                )}
              </button>
              <button onClick={() => { setMarkupsListOpen(o => !o); setMoreMenuOpen(false) }}
                className="w-full flex items-center gap-3 px-4 py-2 text-[13px] text-white/80 hover:bg-white/[0.06] transition-colors">
                <FileSpreadsheet size={15} className="text-white/40 shrink-0" />
                <span>Markups List</span>
              </button>

              {bookmarks.length > 0 && (
                <button onClick={() => { setBookmarksOpen(o => !o); setMoreMenuOpen(false) }}
                  className="w-full flex items-center gap-3 px-4 py-2 text-[13px] text-white/80 hover:bg-white/[0.06] transition-colors">
                  <BookOpen size={15} className="text-white/40 shrink-0" />
                  <span>Bookmarks</span>
                </button>
              )}

              <div className="h-px bg-white/[0.06] my-1 mx-3" />

              <button onClick={() => { setPresetsOpen(o => !o); setMoreMenuOpen(false) }}
                className="w-full flex items-center gap-3 px-4 py-2 text-[13px] text-white/80 hover:bg-white/[0.06] transition-colors">
                <Star size={15} className="text-white/40 shrink-0" />
                <span>Tool Presets</span>
              </button>
              <button onClick={() => { setCompareOpen(true); setMoreMenuOpen(false) }}
                className="w-full flex items-center gap-3 px-4 py-2 text-[13px] text-white/80 hover:bg-white/[0.06] transition-colors">
                <Blend size={15} className="text-white/40 shrink-0" />
                <span>Compare PDFs</span>
              </button>

              <div className="h-px bg-white/[0.06] my-1 mx-3" />

              <button onClick={() => { setStampLibraryOpen(true); setMoreMenuOpen(false) }}
                className="w-full flex items-center gap-3 px-4 py-2 text-[13px] text-white/80 hover:bg-white/[0.06] transition-colors">
                <ImagePlus size={15} className="text-white/40 shrink-0" />
                <span>Stamp Library</span>
              </button>

              <div className="h-px bg-white/[0.06] my-1 mx-3" />

              <button onClick={() => { handleSaveProgress(); setMoreMenuOpen(false) }}
                className="w-full flex items-center gap-3 px-4 py-2 text-[13px] text-white/80 hover:bg-white/[0.06] transition-colors">
                <Save size={15} className="text-white/40 shrink-0" />
                <span>Save Progress</span>
              </button>
              <button onClick={() => { progressFileInputRef.current?.click(); setMoreMenuOpen(false) }}
                className="w-full flex items-center gap-3 px-4 py-2 text-[13px] text-white/80 hover:bg-white/[0.06] transition-colors">
                <FolderOpen size={15} className="text-white/40 shrink-0" />
                <span>Load Progress</span>
              </button>
            </div>
          )}
        </div>

        {/* Email, Print, Report, CSV, New, Export */}
        <Button variant="ghost" size="sm" onClick={() => setEmailModalOpen(true)} icon={<Mail size={12} />}>
          Email
        </Button>
        <Button variant="ghost" size="sm" disabled={isPrinting} onClick={handlePrint} icon={<Printer size={12} />}>
          {isPrinting ? 'Printing...' : 'Print'}
        </Button>
        <Button variant="ghost" size="sm" onClick={async () => {
          try {
            const reportBytes = await generateMarkupReport({
              fileName: pdfFile.name,
              pageCount: pdfFile.pageCount,
              pageRefsMap: pageRefsMap.current,
              annotations, measurements, polyMeasurements, countGroups,
              commentThreads, stickyNotes, calibration,
            })
            downloadBlob(new Blob([reportBytes], { type: 'application/pdf' }), `report-${pdfFile.name}`)
          } catch {
            addToast({ type: 'error', message: 'Report generation failed' })
          }
        }} icon={<FileText size={12} />}>
          Report
        </Button>
        {(Object.keys(measurements).length > 0 || Object.keys(polyMeasurements).length > 0 || Object.keys(countGroups).length > 0) && (
          <Button variant="ghost" size="sm" onClick={() => {
            const rows = gatherMeasurementData(measurements, polyMeasurements, countGroups, calibration)
            if (rows.length === 0) return
            exportMeasurementsToCSV(rows, `measurements-${pdfFile.name.replace('.pdf', '')}.csv`)
          }} icon={<FileSpreadsheet size={12} />}>
            CSV
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={handleReset} icon={<RotateCcw size={12} />}>
          New
        </Button>
        {exportError && (
          <div className="flex items-center gap-1 px-2 py-0.5 rounded bg-red-500/10 border border-red-500/20">
            <span className="text-[10px] text-red-400">{exportError}</span>
            <button onClick={() => setExportError(null)} className="p-0.5 text-red-400/60 hover:text-red-400"><X size={10} /></button>
          </div>
        )}
        <Button size="sm" onClick={() => setExportModalOpen(true)} disabled={isExporting} icon={<Download size={12} />}>
          {isExporting ? 'Exporting...' : 'Export PDF'}
        </Button>
      </div>
      )}

      {/* ── Find Bar ── */}
      {findOpen && (
        <div className="flex items-center gap-2 px-3 py-1 border-b border-white/[0.06] bg-[#001218] flex-shrink-0">
          <Search size={12} className="text-white/40 flex-shrink-0" />
          <input
            ref={findInputRef}
            type="text"
            placeholder="Find text… (Enter to search)"
            value={findQuery}
            onChange={e => setFindQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                if (findMatches.length > 0 && findCommittedQuery === findQuery.trim()) {
                  // Already searched — cycle through matches
                  requestFindNavigation()
                  if (e.shiftKey) setFindIdx(i => (i - 1 + findMatches.length) % findMatches.length)
                  else setFindIdx(i => (i + 1) % findMatches.length)
                } else {
                  // First Enter or query changed — run search
                  executeFind({ navigate: true })
                }
              }
              if (e.key === 'Escape') { setFindOpen(false); setFindQuery(''); setFindCommittedQuery(''); setFindMatches([]); ocrAbortRef.current?.abort(); setOcrScanning(false) }
            }}
            className="flex-1 bg-transparent text-xs text-white outline-none placeholder:text-white/30"
          />
          {findMatches.length > 0 && (
            <span className="text-xs text-white/40 flex-shrink-0">{findIdx + 1} / {findMatches.length}</span>
          )}
          {findCommittedQuery && findMatches.length === 0 && !ocrScanning && (
            <span className="text-xs text-red-400/70 flex-shrink-0">No matches</span>
          )}
          {ocrScanning && (
            <span className="text-xs text-[#14B8A6]/70 flex-shrink-0 animate-pulse">OCR scanning...</span>
          )}
          <button
            onClick={() => setFindCaseSensitive(v => !v)}
            title="Case sensitive (Alt+C)"
            className={`px-1 py-0.5 rounded text-[10px] font-medium flex-shrink-0 transition-colors ${
              findCaseSensitive ? 'bg-[#14B8A6]/20 text-[#14B8A6] border border-[#14B8A6]/30' : 'text-white/30 hover:text-white/50 border border-white/[0.08]'
            }`}
          >Aa</button>
          <button onClick={() => { requestFindNavigation(); setFindIdx(i => (i - 1 + Math.max(1, findMatches.length)) % Math.max(1, findMatches.length)) }} disabled={findMatches.length === 0}
            className="p-0.5 text-white/40 hover:text-white disabled:opacity-30 rounded">
            <ChevronLeft size={12} />
          </button>
          <button onClick={() => { requestFindNavigation(); setFindIdx(i => (i + 1) % Math.max(1, findMatches.length)) }} disabled={findMatches.length === 0}
            className="p-0.5 text-white/40 hover:text-white disabled:opacity-30 rounded">
            <ChevronRight size={12} />
          </button>
          <button onClick={() => { setFindOpen(false); setFindQuery(''); setFindCommittedQuery(''); setFindMatches([]); ocrAbortRef.current?.abort(); setOcrScanning(false) }} className="p-0.5 text-white/40 hover:text-white rounded">
            <X size={12} />
          </button>
        </div>
      )}

      {showTextProps && <TextToolbar callout={isCallout} format={textFormat} selected={!!textTarget}
        editing={!!editingAnn} arrowCount={textTarget?.arrows?.length ?? 0}
        onFormat={applyFormat} onDone={() => commitTextEditing()} refocus={refocusText}
        onEdit={() => { if (textTarget) enterEditMode(textTarget.id) }}
        onAddArrow={addArrow} onRemoveArrow={() => removeArrow(selectedArrowIdx ?? (textTarget?.arrows?.length ?? 1) - 1)} />}
      {isMobile && textField && <div className="mt-text-mobile">{textField}</div>}

      {/* ── Contextual Properties Bar ── */}
      {/* Hidden on mobile (long-press popover replaces it) AND in focus
          mode (same rule as the top bar). */}
      {!showTextProps && !isMobile && !focusMode && (
      <div className="flex items-center gap-2 px-3 py-1 border-b border-white/[0.06] flex-shrink-0"
        style={{ minHeight: isTouchDevice ? 49 : 45 }}>
        {/* Color picker */}
        {showColorPicker && (
          <ColorPicker
            value={color}
            onChange={c => {
              setColor(c)
              addRecentColor(c)
              if (selectedAnnId) updateAnnotation(selectedAnnId, { color: c })
            }}
            presets={(activeTool === 'highlighter' || activeTool === 'textHighlight') ? HIGHLIGHT_COLORS : ANN_COLORS}
            recentColors={recentColors}
          />
        )}

        {/* Stroke width */}
        {showStrokeWidth && (
          <div className="flex items-center gap-1">
            <span className="text-[10px] text-white/40">Width</span>
            <input type="range" min={1} max={20} value={strokeWidth}
              onChange={e => {
                const val = Number(e.target.value)
                setStrokeWidth(val)
                if (selectedAnnId && isShapeAnnSelected) updateAnnotation(selectedAnnId, { strokeWidth: val })
              }}
              className="w-16 h-1 bg-white/[0.08] rounded-full appearance-none cursor-pointer
                [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3
                [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#14B8A6] [&::-webkit-slider-thumb]:cursor-pointer" />
            <span className="text-[10px] text-white/40 w-4">{strokeWidth}</span>
          </div>
        )}

        {/* Opacity */}
        {showOpacity && activeTool !== 'highlighter' && (
          <div className="flex items-center gap-1">
            <span className="text-[10px] text-white/40">Opacity</span>
            <input type="range" min={10} max={100} step={5} value={opacity}
              onChange={e => {
                const val = Number(e.target.value)
                setOpacity(val)
                if (selectedAnnId) updateAnnotation(selectedAnnId, { opacity: val / 100 })
              }}
              className="w-14 h-1 bg-white/[0.08] rounded-full appearance-none cursor-pointer
                [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3
                [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#14B8A6] [&::-webkit-slider-thumb]:cursor-pointer" />
            <span className="text-[10px] text-white/40 w-6">{opacity}%</span>
          </div>
        )}

        {/* Fill/stroke toggle -- shapes only */}
        {(activeTool === 'rectangle' || activeTool === 'circle' || activeTool === 'cloud' || activeTool === 'polygon' ||
          (activeTool === 'select' && selectedAnn && (selectedAnn.type === 'rectangle' || selectedAnn.type === 'circle' || selectedAnn.type === 'cloud' || selectedAnn.type === 'polygon'))) && (
          <div className="flex items-center gap-1">
            <div className="flex items-center gap-0.5">
              <span className="text-[9px] text-white/40">Stroke</span>
              <div className="w-4 h-4 rounded border border-white/20" style={{ backgroundColor: color }} />
            </div>
            <div className="w-px h-4 bg-white/10 mx-0.5" />
            <button
              onClick={() => {
                if (fillColor) {
                  setFillColor(null)
                  if (selectedAnnId) updateAnnotation(selectedAnnId, { fillColor: undefined })
                } else {
                  const fc = color + '40'
                  setFillColor(fc)
                  if (selectedAnnId) updateAnnotation(selectedAnnId, { fillColor: fc })
                }
              }}
              className={`flex items-center gap-0.5 px-1 py-0.5 rounded text-[9px] font-medium transition-colors ${
                fillColor ? 'bg-white/10 text-white/60' : 'text-white/30 hover:text-white/50 border border-white/[0.08]'
              }`}
            >
              <span>Fill</span>
              <div
                className="w-3 h-3 rounded-sm border"
                style={{
                  backgroundColor: fillColor || 'transparent',
                  borderColor: fillColor ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.15)',
                  backgroundImage: !fillColor ? 'linear-gradient(135deg, transparent 45%, rgba(255,80,80,0.5) 45%, rgba(255,80,80,0.5) 55%, transparent 55%)' : undefined,
                }}
              />
            </button>
            {fillColor && (
              <label className="w-5 h-5 rounded cursor-pointer border border-white/[0.1] overflow-hidden flex-shrink-0" style={{ backgroundColor: fillColor }}>
                <input type="color" value={fillColor.slice(0, 7)}
                  onChange={e => {
                    const fc = e.target.value + fillColor.slice(7)
                    setFillColor(fc)
                    addRecentColor(e.target.value)
                    if (selectedAnnId) updateAnnotation(selectedAnnId, { fillColor: fc })
                  }}
                  className="opacity-0 w-0 h-0"
                />
              </label>
            )}
          </div>
        )}

        {/* Corner radius — rectangle only */}
        {(activeTool === 'rectangle' || (activeTool === 'select' && selectedAnn?.type === 'rectangle')) && (
          <div className="flex items-center gap-1">
            <span className="text-[10px] text-white/40">Radius</span>
            <input type="range" min={0} max={30} value={cornerRadius}
              onChange={e => {
                const val = Number(e.target.value)
                setCornerRadius(val)
                if (selectedAnnId) updateAnnotation(selectedAnnId, { cornerRadius: val })
              }}
              className="w-12 h-1 bg-white/[0.08] rounded-full appearance-none cursor-pointer
                [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3
                [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#14B8A6] [&::-webkit-slider-thumb]:cursor-pointer" />
            <span className="text-[10px] text-white/40 w-4">{cornerRadius}</span>
          </div>
        )}

        {/* Dash pattern — shapes/lines */}
        {(activeTool === 'rectangle' || activeTool === 'circle' || activeTool === 'line' || activeTool === 'arrow' || activeTool === 'cloud' || activeTool === 'polygon' ||
          (activeTool === 'select' && selectedAnn && ['rectangle', 'circle', 'line', 'arrow', 'cloud', 'polygon'].includes(selectedAnn.type))) && (
          <div className="flex items-center gap-0.5">
            {(['solid', 'dashed', 'dotted'] as const).map(dp => (
              <button key={dp} onClick={() => {
                setDashPattern(dp)
                if (selectedAnnId) updateAnnotation(selectedAnnId, { dashPattern: dp === 'solid' ? undefined : dp })
              }}
                className={`px-1.5 py-0.5 rounded text-[9px] font-medium transition-colors ${
                  dashPattern === dp ? 'bg-[#14B8A6]/20 text-[#14B8A6] border border-[#14B8A6]/30' : 'text-white/30 hover:text-white/50 border border-white/[0.08]'
                }`}>
                {dp === 'solid' ? '━' : dp === 'dashed' ? '╌' : '┈'}
              </button>
            ))}
          </div>
        )}

        {/* Double-headed arrow */}
        {(activeTool === 'arrow' || (activeTool === 'select' && selectedAnn?.type === 'arrow')) && (
          <button onClick={() => {
            setArrowStart(!arrowStart)
            if (selectedAnnId) updateAnnotation(selectedAnnId, { arrowStart: !arrowStart })
          }}
            title={arrowStart ? 'Double-headed arrow' : 'Single arrow'}
            className={`px-1.5 py-0.5 rounded text-[9px] font-medium transition-colors ${
              arrowStart ? 'bg-[#14B8A6]/20 text-[#14B8A6] border border-[#14B8A6]/30' : 'text-white/30 hover:text-white/50 border border-white/[0.08]'
            }`}>
            {arrowStart ? '↔' : '→'}
          </button>
        )}

        {/* Straight-line mode */}
        {(activeTool === 'pencil' || activeTool === 'highlighter') && (
          <button onClick={() => setStraightLineMode(m => !m)}
            title={straightLineMode ? 'Straight line mode' : 'Freehand mode'}
            className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors ${
              straightLineMode
                ? 'bg-[#14B8A6]/20 text-[#14B8A6] border border-[#14B8A6]/30'
                : 'text-white/40 hover:text-white/60 border border-white/[0.08]'
            }`}>
            {straightLineMode ? 'Straight' : 'Free'}
          </button>
        )}

        {/* Eraser controls */}
        {showEraserControls && (
          <>
            <div className="flex items-center bg-white/[0.06] rounded-md p-0.5">
              <button onClick={() => setEraserMode('partial')} title="Partial erase"
                className={`px-1.5 py-0.5 rounded text-[10px] transition-colors ${
                  eraserMode === 'partial' ? 'bg-[#14B8A6] text-white' : 'text-white/50 hover:text-white'
                }`}>Partial</button>
              <button onClick={() => setEraserMode('object')} title="Object erase"
                className={`px-1.5 py-0.5 rounded text-[10px] transition-colors ${
                  eraserMode === 'object' ? 'bg-[#14B8A6] text-white' : 'text-white/50 hover:text-white'
                }`}>Object</button>
            </div>
            <div className="flex items-center gap-1">
              <span className="text-[10px] text-white/40">Size</span>
              <input type="range" min={5} max={50} value={eraserRadius}
                onChange={e => setEraserRadius(Number(e.target.value))}
                className="w-16 h-1 bg-white/[0.08] rounded-full appearance-none cursor-pointer
                  [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3
                  [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#14B8A6] [&::-webkit-slider-thumb]:cursor-pointer" />
              <span className="text-[10px] text-white/40 w-5">{eraserRadius}</span>
            </div>
          </>
        )}

        {/* Highlighter quick-access color presets */}
        {(activeTool === 'highlighter' || activeTool === 'textHighlight') && (
          <div className="flex items-center gap-1">
            {(['#FFFF00', '#FF69B4', '#00FF00', '#00BFFF', '#FFA500'] as const).map(hc => (
              <button key={hc} onClick={() => { setColor(hc); if (selectedAnnId) updateAnnotation(selectedAnnId, { color: hc }) }}
                className={`w-5 h-5 rounded-full border-2 transition-all ${color === hc ? 'border-white scale-110' : 'border-transparent hover:border-white/40'}`}
                style={{ backgroundColor: hc, opacity: 0.7 }}
                title={hc}
              />
            ))}
          </div>
        )}

        {/* Measure controls */}
        {showMeasureControls && (
          <>
            {calibration.pixelsPerUnit !== null && (
              <span className="text-[10px] text-cyan-400/70">
                Scale: {calibration.pixelsPerUnit.toFixed(1)} px/{calibration.unit}
              </span>
            )}
            {(measurements[currentPage] || []).length > 0 && (
              <button
                onClick={() => {
                  setMeasurements(prev => { const next = { ...prev }; delete next[currentPage]; return next })
                  setSelectedMeasureId(null)
                }}
                className="px-1.5 py-0.5 rounded text-[10px] text-white/40 hover:text-white/60 border border-white/[0.08]">
                Clear All
              </button>
            )}
            {calibration.pixelsPerUnit !== null && (
              <button
                onClick={() => setCalibration({ pixelsPerUnit: null, unit: 'in' })}
                className="px-1.5 py-0.5 rounded text-[10px] text-white/40 hover:text-white/60 border border-white/[0.08]">
                Reset Scale
              </button>
            )}
          </>
        )}

        {/* Stamp controls — tool mode or stamp selected */}
        {(activeTool === 'stamp' || (activeTool === 'select' && selectedAnn?.type === 'stamp')) && (
          <div className="flex items-center gap-1 flex-wrap">
            {STAMP_PRESETS.map(preset => {
              const isActive = activeTool === 'stamp'
                ? activeStampPreset.label === preset.label
                : selectedAnn?.stampType === preset.label
              return (
                <button
                  key={preset.label}
                  onClick={() => {
                    if (activeTool === 'stamp') { setActiveStampPreset(preset) }
                    else if (selectedAnnId) {
                      const p = STAMP_PRESETS.find(s => s.label === preset.label)
                      if (p) updateAnnotation(selectedAnnId, { stampType: p.label, color: p.color, backgroundColor: p.bg })
                    }
                  }}
                  className={`px-1.5 py-0.5 rounded text-[9px] font-bold transition-colors border ${
                    isActive
                      ? 'border-current ring-1 ring-inset ring-current'
                      : 'border-white/[0.1] text-white/40 hover:border-white/30 hover:text-white/70'
                  }`}
                  style={isActive ? { color: preset.color, borderColor: preset.color } : {}}>
                  {preset.label}
                </button>
              )
            })}
          </div>
        )}

        {/* Crop controls */}
        {showCropControls && (
          <>
            <span className="text-[10px] text-white/40">Drag to set crop region</span>
            {cropRegions[currentPage] && (
              <button
                onClick={() => { setCropRegions(prev => { const next = { ...prev }; delete next[currentPage]; return next }) }}
                className="px-1.5 py-0.5 rounded text-[10px] text-white/40 hover:text-white/60 border border-white/[0.08]">
                Clear Crop
              </button>
            )}
          </>
        )}

        {/* Select hint */}
        {activeTool === 'select' && !selectedAnn && (
          <span className="text-[10px] text-white/25 italic">Click to select annotations</span>
        )}
      </div>
      )}

      {/* ── Content: sidebar + canvas ──────────────── */}
      <div className="flex-1 flex overflow-hidden">
        {/* Thumbnail sidebar */}
        {!isMobile && sidebarOpen && (
          <div className="w-48 border-r border-white/[0.06] bg-black/20 flex flex-col flex-shrink-0">
            <div className="px-3 py-2 text-xs text-white/50 font-medium border-b border-white/[0.06]">
              Pages ({pdfFile.pageCount})
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-2">
              {Array.from({ length: pdfFile.pageCount }, (_, i) => i + 1).map(pageNum => (
                <ThumbnailItem
                  key={pageNum}
                  pageNum={pageNum}
                  thumbnail={thumbnails[pageNum]}
                  isCurrent={pageNum === currentPage}
                  isSelected={pageNum === selectedThumbPage}
                  hasAnnotations={(annotations[pageNum] || []).length > 0}
                  onVisible={handleThumbVisible}
                  onClick={handleThumbClick}
                  onDoubleClick={handleThumbClick}
                />
              ))}
            </div>
          </div>
        )}

        {/* ── Canvas area ─────────────────────────── */}
        <div
          ref={scrollRef}
          data-testid="pdf-scroll"
          className="flex-1 overflow-auto bg-black/20 relative"
          style={{ overscrollBehavior: 'contain', overflowAnchor: 'none', touchAction: 'pan-x pan-y' }}
        >
          {/*
            Focus-mode corner exit button — faint by default, more visible
            on hover/tap. Fixed to the top-left of the canvas area so it's
            reachable on both desktop and tablet once the top bar is
            hidden. Hidden on mobile because the mobile peek bar already
            has its own focus toggle in the top overlay.
          */}
          {focusMode && !isMobile && (
            <button
              onClick={() => {
                setFocusMode(false)
                if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
              }}
              title="Exit focus mode (Shift+F)"
              aria-label="Exit focus mode"
              className="absolute top-3 left-3 z-30 w-9 h-9 rounded-full flex items-center justify-center bg-black/20 backdrop-blur-sm text-white/30 hover:text-white hover:bg-black/50 transition-all border border-white/[0.08]"
            >
              <Minimize2 size={14} />
            </button>
          )}

          {/* ── Alignment toolbar — shown when 2+ annotations selected ── */}
          {selectedAnnIds.size >= 2 && !editingTextId && (
            <div className="sticky top-2 z-40 flex justify-center pointer-events-none" style={{ marginBottom: -32 }}>
              <div className="pointer-events-auto flex items-center gap-0.5 px-2 py-1 bg-[#1a1a2e]/95 backdrop-blur border border-white/[0.1] rounded-lg shadow-xl">
                <span className="text-[9px] text-white/40 mr-1 select-none">{selectedAnnIds.size} sel</span>
                <button onClick={() => handleAlign('left')} title="Align Left" className="p-1 hover:bg-white/10 rounded transition-colors">
                  <AlignStartVertical size={14} className="text-white/70" />
                </button>
                <button onClick={() => handleAlign('center')} title="Align Center Horizontally" className="p-1 hover:bg-white/10 rounded transition-colors">
                  <AlignCenterVertical size={14} className="text-white/70" />
                </button>
                <button onClick={() => handleAlign('right')} title="Align Right" className="p-1 hover:bg-white/10 rounded transition-colors">
                  <AlignEndVertical size={14} className="text-white/70" />
                </button>
                <div className="w-px h-4 bg-white/10 mx-0.5" />
                <button onClick={() => handleAlign('top')} title="Align Top" className="p-1 hover:bg-white/10 rounded transition-colors">
                  <AlignStartHorizontal size={14} className="text-white/70" />
                </button>
                <button onClick={() => handleAlign('middle')} title="Align Middle Vertically" className="p-1 hover:bg-white/10 rounded transition-colors">
                  <AlignCenterHorizontal size={14} className="text-white/70" />
                </button>
                <button onClick={() => handleAlign('bottom')} title="Align Bottom" className="p-1 hover:bg-white/10 rounded transition-colors">
                  <AlignEndHorizontal size={14} className="text-white/70" />
                </button>
                {selectedAnnIds.size >= 3 && (
                  <>
                    <div className="w-px h-4 bg-white/10 mx-0.5" />
                    <button onClick={() => handleAlign('distributeH')} title="Distribute Horizontally" className="p-1 hover:bg-white/10 rounded transition-colors">
                      <AlignHorizontalSpaceBetween size={14} className="text-white/70" />
                    </button>
                    <button onClick={() => handleAlign('distributeV')} title="Distribute Vertically" className="p-1 hover:bg-white/10 rounded transition-colors">
                      <AlignVerticalSpaceBetween size={14} className="text-white/70" />
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Drag-to-delete trash zone — appears when dragging an annotation.
              Fixed to the bottom-right of the scroll container so it's always
              reachable regardless of scroll position or zoom level. */}
          <div
            ref={trashZoneRef}
            className={`absolute bottom-4 right-4 z-30 flex items-center justify-center rounded-2xl transition-all duration-200 pointer-events-none ${
              isDraggingAnn
                ? isOverTrash
                  ? 'w-20 h-20 bg-red-500/30 border-2 border-red-400 scale-110'
                  : 'w-16 h-16 bg-black/30 backdrop-blur-sm border border-white/20'
                : 'w-0 h-0 opacity-0'
            }`}
          >
            <Trash2
              size={isDraggingAnn ? (isOverTrash ? 28 : 22) : 0}
              className={`transition-all duration-200 ${isOverTrash ? 'text-red-300' : 'text-white/50'}`}
            />
          </div>

          <div ref={paddedWrapperRef} style={{
            display: 'inline-block',
            minWidth: '100%',
            minHeight: '100%',
            boxSizing: 'border-box',
            padding: 24,
          }}>
          <div
            ref={gestureTransformRef}
            data-testid="pdf-gesture-layer"
            style={{ transformOrigin: '0 0', width: innerScaledW || undefined, marginInline: 'auto' }}
          >
          <div
            ref={zoomLayoutRef}
            style={{
              // Prevent the unscaled absolute child from extending the native
              // scroll range when zoomed below 100%.
              overflow: 'clip',
              width: innerScaledW || undefined,
              height: innerScaledH || undefined,
              position: 'relative',
            }}
          >
          <div ref={innerRef} style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: naturalW || undefined,
            transform: `scale(${zoom})`,
            transformOrigin: '0 0',
            gap: unscaledPageGap,
            cursor: canvasCursor || (activeTool === 'select' && selectedAnnId ? 'default' : CURSOR_MAP[activeTool]),
          }} className="flex flex-col items-center">
            {pageStack}
          </div>
          </div>
          </div>
          </div>
        </div>

        {/* ── Right Tool Panel ── */}
        {isTouchDevice || isMobile ? (
          /* ── DRAWER MODE (tablet + all mobile) ── */
          <>
            {/* Handle tab at right edge */}
            {!drawerOpen && (
              <button
                onClick={() => setDrawerOpen(true)}
                className="fixed right-0 top-1/2 -translate-y-1/2 z-40 w-6 h-20 bg-white/10 hover:bg-white/20 rounded-l-lg flex items-center justify-center transition-colors"
                title="Open tools"
              >
                <ChevronsLeft size={14} className="text-white/50" />
              </button>
            )}

            {/* Backdrop (only when open and not pinned) */}
            {drawerOpen && !drawerPinned && (
              <div
                className="fixed inset-0 bg-black/30 z-40"
                onClick={() => setDrawerOpen(false)}
              />
            )}

            {/* Drawer panel */}
            <div className={`fixed top-0 right-0 h-full w-[200px] bg-[#0a1929]/95 backdrop-blur-sm border-l border-white/[0.06] z-50 transform transition-transform duration-200 ease-out ${
              drawerOpen ? 'translate-x-0' : 'translate-x-full'
            } flex flex-col py-3 px-2 overflow-y-auto`}>
              {/* Drawer header */}
              <div className="flex items-center justify-between px-2 pb-2 mb-2 border-b border-white/[0.06]">
                <span className="text-xs text-white/40 font-medium">Tools</span>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setDrawerPinned(p => !p)}
                    className={`p-1 rounded transition-colors ${drawerPinned ? 'text-[#14B8A6]' : 'text-white/30 hover:text-white/60'}`}
                    title={drawerPinned ? 'Unpin drawer' : 'Pin drawer open'}
                  >
                    <Pin size={12} />
                  </button>
                  <button
                    onClick={() => setDrawerOpen(false)}
                    className="p-1 rounded text-white/30 hover:text-white/60 transition-colors"
                    title="Close"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>

              {/* ── Primary Tools (drawer, always expanded) ── */}

              {/* Select */}
              <button onClick={() => selectToolInDrawer(() => setActiveTool('select'))} title="Select (S)"
                className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                  activeTool === 'select'
                    ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                    : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                }`}>
                <MousePointer2 size={15} />
                <span className="text-xs truncate">Select</span>
                <span className="ml-auto text-[10px] opacity-40">S</span>
              </button>

              {/* Shapes dropdown (inline) */}
              <div className="relative">
                <button
                  onClick={() => { if (!isDrawTool) setActiveTool(activeDraw); setDrawerShapesOpen(o => !o) }}
                  title={activeDrawDef.label}
                  className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                    isDrawTool
                      ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                      : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                  }`}>
                  <ActiveDrawIcon size={15} />
                  <span className="text-xs truncate">{activeDrawDef.label}</span>
                  <ChevronDown size={10} className={`ml-auto opacity-40 transition-transform ${drawerShapesOpen ? 'rotate-180' : ''}`} />
                </button>
                {drawerShapesOpen && (
                  <div className="ml-4 border-l border-white/[0.06] pl-2 py-1">
                    {DRAW_TOOLS.map(s => (
                      <button key={s.type}
                        onClick={() => selectToolInDrawer(() => { setActiveTool(s.type); setActiveDraw(s.type); setDrawerShapesOpen(false) })}
                        className={`w-full flex items-center gap-2 px-2 py-1.5 text-xs rounded transition-colors ${
                          activeTool === s.type ? 'bg-[#14B8A6]/20 text-[#14B8A6]' : 'text-white/60 hover:text-white hover:bg-white/[0.06]'
                        }`}>
                        <s.icon size={14} />
                        {s.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Highlight */}
              <button
                onClick={() => selectToolInDrawer(() => {
                  if (selectTextToolbar) {
                    const ann: Annotation = { id: genId(), createdAt: Date.now(), type: 'highlighter', points: [{ x: 0, y: 0 }], color: '#FFFF00', strokeWidth: 0, opacity: 0.4, fontSize, rects: [...selectTextToolbar.rects] }
                    commitAnnotation(ann); setSelectTextToolbar(null); redrawAll()
                  } else { setActiveTool('highlighter'); setActiveHighlight('highlighter') }
                })}
                title="Highlight (H)"
                className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                  activeTool === 'highlighter'
                    ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                    : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                }`}>
                <Highlighter size={15} />
                <span className="text-xs truncate">Highlight</span>
                <span className="ml-auto text-[10px] opacity-40">H</span>
              </button>

              {/* Strikethrough */}
              <button
                onClick={() => selectToolInDrawer(() => {
                  if (selectTextToolbar) {
                    const ann: Annotation = { id: genId(), createdAt: Date.now(), type: 'highlighter', points: [{ x: 0, y: 0 }], color: '#FF0000', strokeWidth: 0, opacity: 1, fontSize, rects: [...selectTextToolbar.rects], strikethrough: true }
                    commitAnnotation(ann); setSelectTextToolbar(null); redrawAll()
                  } else { setActiveTool('textStrikethrough'); setActiveHighlight('textStrikethrough') }
                })}
                title="Strikethrough (Shift+X)"
                className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                  activeTool === 'textStrikethrough'
                    ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                    : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                }`}>
                <Strikethrough size={15} />
                <span className="text-xs truncate">Strikethrough</span>
              </button>

              {textTools(true)}

              {/* Eraser */}
              <button onClick={() => selectToolInDrawer(() => setActiveTool('eraser'))} title="Eraser (E)"
                className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                  activeTool === 'eraser'
                    ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                    : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                }`}>
                <Eraser size={15} />
                <span className="text-xs truncate">Eraser</span>
                <span className="ml-auto text-[10px] opacity-40">E</span>
              </button>

              {/* Measure dropdown (inline) */}
              <div className="relative">
                <button onClick={() => { if (activeTool === 'measure') { setDrawerMeasureOpen(o => !o) } else { setActiveTool('measure'); setDrawerMeasureOpen(false) } }} title="Measure (M)"
                  className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                    activeTool === 'measure'
                      ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                      : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                  }`}>
                  <Ruler size={15} />
                  <span className="text-xs truncate">Measure</span>
                  <ChevronDown size={10} className={`ml-auto opacity-40 transition-transform ${drawerMeasureOpen ? 'rotate-180' : ''}`} />
                </button>
                {drawerMeasureOpen && (
                  <div className="ml-4 border-l border-white/[0.06] pl-2 py-1">
                    {MEASURE_MODES.map(({ mode, label }) => (
                      <button key={mode}
                        onClick={() => { setMeasureMode(mode); setActiveTool('measure'); setDrawerMeasureOpen(false); if (!drawerPinned) setDrawerOpen(false) }}
                        className={`w-full text-left px-2 py-1.5 text-xs rounded transition-colors ${
                          measureMode === mode ? 'text-[#14B8A6] bg-[#14B8A6]/10' : 'text-white/70 hover:text-white hover:bg-white/[0.06]'
                        }`}>
                        {label}
                      </button>
                    ))}
                    <div className="h-px bg-white/[0.08] my-1" />
                    <label className="flex items-center gap-2 px-2 py-1.5 text-xs text-white/70 cursor-pointer hover:bg-white/[0.06] rounded">
                      <input type="checkbox" checked={edgeSnappingEnabled}
                        onChange={e => setEdgeSnappingEnabled(e.target.checked)}
                        className="rounded border-white/20 bg-white/10 text-[#14B8A6] focus:ring-[#14B8A6]" />
                      Edge Snap
                    </label>
                    <label className="flex items-center gap-2 px-2 py-1.5 text-xs text-white/70 cursor-pointer hover:bg-white/[0.06] rounded">
                      <input type="checkbox" checked={precisionSnapMode}
                        onChange={e => setPrecisionSnapMode(e.target.checked)}
                        className="rounded border-white/20 bg-white/10 text-[#14B8A6] focus:ring-[#14B8A6]" />
                      Precision Mode
                    </label>
                  </div>
                )}
              </div>

              {/* ── Divider between primary and secondary ── */}
              <div className="w-full h-px bg-white/[0.06] my-1.5" />

              {/* ── More Tools Expander ── */}
              <button
                onClick={() => setDrawerMoreToolsOpen(prev => !prev)}
                className="flex items-center gap-2 px-2.5 py-1.5 w-full rounded-lg transition-colors border border-dashed border-white/[0.08] text-white/30 hover:text-white/50"
                title="More tools"
              >
                <MoreHorizontal size={14} />
                <span className="text-xs">More tools</span>
                <ChevronDown size={12} className={`ml-auto transition-transform ${drawerMoreToolsOpen ? 'rotate-180' : ''}`} />
              </button>

              {/* ── Secondary Tools (collapsible) ── */}
              {drawerMoreToolsOpen && (
                <>
                  {/* Stamp (inline) */}
                  <div className="relative">
                    <button
                      onClick={() => { setActiveTool('stamp'); setDrawerStampOpen(o => !o) }}
                      title="Stamp"
                      className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                        activeTool === 'stamp'
                          ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                          : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                      }`}>
                      <Tag size={15} />
                      <span className="text-xs truncate">Stamp</span>
                      <ChevronDown size={10} className={`ml-auto opacity-40 transition-transform ${drawerStampOpen ? 'rotate-180' : ''}`} />
                    </button>
                    {drawerStampOpen && (
                      <div className="ml-4 border-l border-white/[0.06] pl-2 py-1">
                        {STAMP_PRESETS.map(preset => (
                          <button key={preset.label}
                            onClick={() => selectToolInDrawer(() => { setActiveStampPreset(preset); setDrawerStampOpen(false) })}
                            className={`w-full flex items-center gap-2 px-2 py-1.5 text-xs rounded transition-colors ${
                              activeStampPreset.label === preset.label ? 'bg-[#14B8A6]/20 text-[#14B8A6]' : 'text-white/60 hover:text-white hover:bg-white/[0.06]'
                            }`}>
                            <span className="font-bold text-[10px]" style={{ color: preset.color }}>{preset.label}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Crop */}
                  <button onClick={() => selectToolInDrawer(() => setActiveTool('crop'))} title="Crop page"
                    className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                      activeTool === 'crop'
                        ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                        : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                    }`}>
                    <Crop size={15} />
                    <span className="text-xs truncate">Crop</span>
                  </button>

                  {/* Image Stamp */}
                  <button onClick={() => selectToolInDrawer(() => {
                    setActiveTool('imageStamp')
                    const input = document.createElement('input')
                    input.type = 'file'
                    input.accept = 'image/png,image/jpeg,image/svg+xml,image/webp'
                    input.onchange = async () => {
                      const file = input.files?.[0]
                      if (!file) return
                      const reader = new FileReader()
                      reader.onload = () => {
                        const dataUrl = reader.result as string
                        pendingImageRef.current = dataUrl
                      }
                      reader.readAsDataURL(file)
                    }
                    input.click()
                  })} title="Image Stamp (I)"
                    className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                      activeTool === 'imageStamp'
                        ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                        : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                    }`}>
                    <ImagePlus size={15} />
                    <span className="text-xs truncate">Image Stamp</span>
                    <span className="ml-auto text-[10px] opacity-40">I</span>
                  </button>

                  {/* OCR Region Scan */}
                  <button onClick={() => selectToolInDrawer(() => { setActiveTool('ocrRegion'); setOcrRegionResult(null) })} title="OCR Region Scan"
                    className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                      activeTool === 'ocrRegion'
                        ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                        : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                    }`}>
                    <ScanText size={15} />
                    <span className="text-xs truncate">OCR Scan</span>
                  </button>

                  {/* Sticky Note */}
                  <button onClick={() => selectToolInDrawer(() => setActiveTool('note'))} title="Sticky Note (N)"
                    className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                      activeTool === 'note'
                        ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                        : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                    }`}>
                    <StickyNoteIcon size={15} />
                    <span className="text-xs truncate">Sticky Note</span>
                    <span className="ml-auto text-[10px] opacity-40">N</span>
                  </button>
                </>
              )}

              {/* ── Divider before panel toggles ── */}
              <div className="w-full h-px bg-white/[0.06] my-1.5" />

              {/* ── Panel Toggles ── */}

              {/* Layers panel */}
              <button onClick={() => selectToolInDrawer(() => setLayersPanelOpen(prev => !prev))} title="Layers"
                className={`flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                  layersPanelOpen
                    ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                    : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                }`}>
                <Layers size={15} />
                <span className="text-xs truncate">Layers</span>
              </button>

              {/* Comments panel */}
              <button onClick={() => selectToolInDrawer(() => setCommentsPanelOpen(prev => !prev))} title="Comments panel"
                className={`relative flex items-center gap-2 px-2.5 py-2 w-full rounded-lg transition-colors ${
                  commentsPanelOpen
                    ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                    : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                }`}>
                <MessageCircle size={15} />
                <span className="text-xs truncate">Comments</span>
                {commentThreads.length > 0 && (
                  <span className="ml-auto min-w-[14px] h-[14px] flex items-center justify-center px-0.5 text-[8px] font-bold bg-[#14B8A6] text-white rounded-full">
                    {commentThreads.length > 99 ? '99+' : commentThreads.length}
                  </span>
                )}
              </button>

              {/* ── Undo / Redo / Rotate pinned at bottom ── */}
              <div className="mt-auto" />
              <div className="w-full h-px bg-white/[0.06] my-1.5" />
              <div className="flex gap-1 justify-center">
                <button onClick={undo} disabled={!canUndo} className="p-1.5 rounded-lg text-white/30 hover:text-white/60 disabled:text-white/10 transition-colors" title="Undo (Ctrl+Z)">
                  <Undo2 size={14} />
                </button>
                <button onClick={redo} disabled={!canRedo} className="p-1.5 rounded-lg text-white/30 hover:text-white/60 disabled:text-white/10 transition-colors" title="Redo (Ctrl+Shift+Z)">
                  <Redo2 size={14} />
                </button>
                <button onClick={() => rotatePage(-90)} className="p-1.5 rounded-lg text-white/30 hover:text-white/60 transition-colors" title="Rotate CCW">
                  <RotateCcw size={14} />
                </button>
                <button onClick={() => rotatePage(90)} className="p-1.5 rounded-lg text-white/30 hover:text-white/60 transition-colors" title="Rotate CW">
                  <RotateCw size={14} />
                </button>
              </div>
            </div>
          </>
        ) : (
          /* ── NORMAL SIDEBAR MODE ── */
          <div className={`border-l border-white/[0.06] bg-black/20 flex flex-col py-2 gap-0.5 flex-shrink-0 overflow-y-auto overflow-x-hidden transition-all duration-200 ease-out [&_button]:whitespace-nowrap [&_button]:overflow-hidden ${
            toolbarExpanded ? 'w-[140px] px-1.5 items-stretch' : 'w-10 px-0.5 items-center'
          }`}>
            {/* Toggle collapse */}
            <button
              onClick={() => setToolbarExpanded(prev => !prev)}
              className="flex items-center justify-center py-1 mb-1 text-white/30 hover:text-white/60 transition-colors rounded-lg hover:bg-white/[0.06]"
              title={toolbarExpanded ? 'Collapse toolbar' : 'Expand toolbar'}
            >
              {toolbarExpanded ? <ChevronsRight size={14} /> : <ChevronsLeft size={14} />}
            </button>
            <div className={`${toolbarExpanded ? 'w-full' : 'w-6'} h-px bg-white/[0.06] mb-1 self-center`} />

            {/* ── Primary Tools ── */}

            {/* Select */}
            <button onClick={() => setActiveTool('select')} title="Select (S)"
              className={`flex items-center rounded-lg transition-colors ${
                toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
              } ${
                activeTool === 'select'
                  ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                  : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
              }`}>
              <MousePointer2 size={toolbarExpanded ? 15 : 16} />
              {toolbarExpanded && (
                <>
                  <span className="text-xs truncate">Select</span>
                  <span className="ml-auto text-[10px] opacity-40">S</span>
                </>
              )}
            </button>

            {/* Shapes dropdown */}
            <div ref={shapesDropdownRef} className="relative">
              <button
                onClick={() => { if (!isDrawTool) setActiveTool(activeDraw); setShapesDropdownOpen(o => !o) }}
                title={activeDrawDef.label}
                className={`flex items-center rounded-lg transition-colors ${
                  toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
                } ${
                  isDrawTool
                    ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                    : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                }`}>
                <ActiveDrawIcon size={toolbarExpanded ? 15 : 16} />
                {toolbarExpanded && (
                  <>
                    <span className="text-xs truncate">{activeDrawDef.label}</span>
                    <ChevronDown size={10} className="ml-auto opacity-40" />
                  </>
                )}
              </button>
              {shapesDropdownOpen && (
                <div className="absolute top-0 right-full mr-1 bg-[#001a24] border border-white/[0.1] rounded-lg shadow-lg z-50 py-1 min-w-[140px]">
                  {DRAW_TOOLS.map(s => (
                    <button key={s.type}
                      onClick={() => { setActiveTool(s.type); setActiveDraw(s.type); setShapesDropdownOpen(false) }}
                      className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs transition-colors ${
                        activeTool === s.type ? 'bg-[#14B8A6]/20 text-[#14B8A6]' : 'text-white/60 hover:text-white hover:bg-white/[0.06]'
                      }`}>
                      <s.icon size={14} />
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Highlight */}
            <button
              onClick={() => {
                if (selectTextToolbar) {
                  const ann: Annotation = { id: genId(), createdAt: Date.now(), type: 'highlighter', points: [{ x: 0, y: 0 }], color: '#FFFF00', strokeWidth: 0, opacity: 0.4, fontSize, rects: [...selectTextToolbar.rects] }
                  commitAnnotation(ann); setSelectTextToolbar(null); redrawAll()
                } else { setActiveTool('highlighter'); setActiveHighlight('highlighter') }
              }}
              title="Highlight (H)"
              className={`flex items-center rounded-lg transition-colors ${
                toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
              } ${
                activeTool === 'highlighter'
                  ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                  : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
              }`}>
              <Highlighter size={toolbarExpanded ? 15 : 16} />
              {toolbarExpanded && (
                <>
                  <span className="text-xs truncate">Highlight</span>
                  <span className="ml-auto text-[10px] opacity-40">H</span>
                </>
              )}
            </button>

            {/* Strikethrough */}
            <button
              onClick={() => {
                if (selectTextToolbar) {
                  const ann: Annotation = { id: genId(), createdAt: Date.now(), type: 'highlighter', points: [{ x: 0, y: 0 }], color: '#FF0000', strokeWidth: 0, opacity: 1, fontSize, rects: [...selectTextToolbar.rects], strikethrough: true }
                  commitAnnotation(ann); setSelectTextToolbar(null); redrawAll()
                } else { setActiveTool('textStrikethrough'); setActiveHighlight('textStrikethrough') }
              }}
              title="Strikethrough (Shift+X)"
              className={`flex items-center rounded-lg transition-colors ${
                toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
              } ${
                activeTool === 'textStrikethrough'
                  ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                  : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
              }`}>
              <Strikethrough size={toolbarExpanded ? 15 : 16} />
              {toolbarExpanded && (
                <span className="text-xs truncate">Strikethrough</span>
              )}
            </button>

            {textTools(false)}

            {/* Eraser */}
            <button onClick={() => setActiveTool('eraser')} title="Eraser (E)"
              className={`flex items-center rounded-lg transition-colors ${
                toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
              } ${
                activeTool === 'eraser'
                  ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                  : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
              }`}>
              <Eraser size={toolbarExpanded ? 15 : 16} />
              {toolbarExpanded && (
                <>
                  <span className="text-xs truncate">Eraser</span>
                  <span className="ml-auto text-[10px] opacity-40">E</span>
                </>
              )}
            </button>

            {/* Measure dropdown */}
            <div ref={measureDropdownRef} className="relative">
              <button onClick={() => { if (activeTool === 'measure') { setMeasureDropdownOpen(o => !o) } else { setActiveTool('measure'); setMeasureDropdownOpen(false) } }} title="Measure (M)"
                className={`flex items-center rounded-lg transition-colors relative ${
                  toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
                } ${
                  activeTool === 'measure'
                    ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                    : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                }`}>
                <Ruler size={toolbarExpanded ? 15 : 16} />
                {toolbarExpanded ? (
                  <>
                    <span className="text-xs truncate">Measure</span>
                    <span className="ml-auto text-[10px] opacity-40">M</span>
                  </>
                ) : (
                  <ChevronDown size={7} className="absolute bottom-0.5 right-0.5 opacity-50" />
                )}
              </button>
              {measureDropdownOpen && (
                <div className="absolute top-0 right-full mr-1 bg-[#001a24] border border-white/[0.08] rounded-lg shadow-xl py-1 z-50 min-w-[160px]">
                  {MEASURE_MODES.map(({ mode, label }) => (
                    <button key={mode}
                      onClick={() => { setMeasureMode(mode); setActiveTool('measure'); setMeasureDropdownOpen(false) }}
                      className={`w-full text-left px-3 py-1.5 text-xs transition-colors ${
                        measureMode === mode ? 'text-[#14B8A6] bg-[#14B8A6]/10' : 'text-white/70 hover:text-white hover:bg-white/[0.06]'
                      }`}>
                      {label}
                    </button>
                  ))}
                  <div className="h-px bg-white/[0.08] my-1" />
                  <label className="flex items-center gap-2 px-3 py-1.5 text-xs text-white/70 cursor-pointer hover:bg-white/[0.06]">
                    <input type="checkbox" checked={edgeSnappingEnabled}
                      onChange={e => setEdgeSnappingEnabled(e.target.checked)}
                      className="rounded border-white/20 bg-white/10 text-[#14B8A6] focus:ring-[#14B8A6]" />
                    Edge Snap
                  </label>
                  <label className="flex items-center gap-2 px-3 py-1.5 text-xs text-white/70 cursor-pointer hover:bg-white/[0.06]">
                    <input type="checkbox" checked={precisionSnapMode}
                      onChange={e => setPrecisionSnapMode(e.target.checked)}
                      className="rounded border-white/20 bg-white/10 text-[#14B8A6] focus:ring-[#14B8A6]" />
                    Precision Mode
                  </label>
                </div>
              )}
            </div>

            {/* ── Divider between primary and secondary ── */}
            <div className={`${toolbarExpanded ? 'w-full' : 'w-6'} h-px bg-white/[0.06] my-1 self-center`} />

            {/* ── More Tools Expander ── */}
            <button
              onClick={() => setMoreToolsOpen(prev => !prev)}
              className={`flex items-center rounded-lg transition-colors border border-dashed border-white/[0.08] whitespace-nowrap overflow-hidden ${
                toolbarExpanded ? 'gap-2 px-2.5 py-1.5 w-full' : 'justify-center p-1.5'
              } text-white/30 hover:text-white/50`}
              title="More tools"
            >
              <MoreHorizontal size={14} className="shrink-0" />
              {toolbarExpanded && (
                <>
                  <span className="text-xs">More tools</span>
                  <ChevronDown size={12} className={`ml-auto shrink-0 transition-transform ${moreToolsOpen ? 'rotate-180' : ''}`} />
                </>
              )}
            </button>

            {/* ── Secondary Tools (collapsible) ── */}
            {moreToolsOpen && (
              <>
                {/* Stamp */}
                <div ref={stampDropdownRef} className="relative">
                  <button
                    onClick={() => { setActiveTool('stamp'); setStampDropdownOpen(o => !o) }}
                    title="Stamp"
                    className={`flex items-center rounded-lg transition-colors ${
                      toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
                    } ${
                      activeTool === 'stamp'
                        ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                        : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                    }`}>
                    <Tag size={toolbarExpanded ? 15 : 16} />
                    {toolbarExpanded && (
                      <>
                        <span className="text-xs truncate">Stamp</span>
                        <ChevronDown size={10} className="ml-auto opacity-40" />
                      </>
                    )}
                  </button>
                  {stampDropdownOpen && (
                    <div className="absolute top-0 right-full mr-1 bg-[#001a24] border border-white/[0.1] rounded-lg shadow-lg z-50 py-1 min-w-[160px]">
                      {STAMP_PRESETS.map(preset => (
                        <button key={preset.label}
                          onClick={() => { setActiveStampPreset(preset); setStampDropdownOpen(false) }}
                          className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs transition-colors ${
                            activeStampPreset.label === preset.label ? 'bg-[#14B8A6]/20 text-[#14B8A6]' : 'text-white/60 hover:text-white hover:bg-white/[0.06]'
                          }`}>
                          <span className="font-bold text-[10px]" style={{ color: preset.color }}>{preset.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Crop */}
                <button onClick={() => setActiveTool('crop')} title="Crop page"
                  className={`flex items-center rounded-lg transition-colors ${
                    toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
                  } ${
                    activeTool === 'crop'
                      ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                      : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                  }`}>
                  <Crop size={toolbarExpanded ? 15 : 16} />
                  {toolbarExpanded && (
                    <span className="text-xs truncate">Crop</span>
                  )}
                </button>

                {/* Image Stamp */}
                <button onClick={() => {
                  setActiveTool('imageStamp')
                  // Open file picker immediately
                  const input = document.createElement('input')
                  input.type = 'file'
                  input.accept = 'image/png,image/jpeg,image/svg+xml,image/webp'
                  input.onchange = async () => {
                    const file = input.files?.[0]
                    if (!file) return
                    const reader = new FileReader()
                    reader.onload = () => {
                      const dataUrl = reader.result as string
                      // Store pending image for next canvas click
                      pendingImageRef.current = dataUrl
                    }
                    reader.readAsDataURL(file)
                  }
                  input.click()
                }} title="Image Stamp (I)"
                  className={`flex items-center rounded-lg transition-colors ${
                    toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
                  } ${
                    activeTool === 'imageStamp'
                      ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                      : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                  }`}>
                  <ImagePlus size={toolbarExpanded ? 15 : 16} />
                  {toolbarExpanded && (
                    <>
                      <span className="text-xs truncate">Image Stamp</span>
                      <span className="ml-auto text-[10px] opacity-40">I</span>
                    </>
                  )}
                </button>

                {/* OCR Region Scan */}
                <button onClick={() => { setActiveTool('ocrRegion'); setOcrRegionResult(null) }} title="OCR Region Scan"
                  className={`flex items-center rounded-lg transition-colors ${
                    toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
                  } ${
                    activeTool === 'ocrRegion'
                      ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                      : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                  }`}>
                  <ScanText size={toolbarExpanded ? 15 : 16} />
                  {toolbarExpanded && (
                    <span className="text-xs truncate">OCR Scan</span>
                  )}
                </button>

                {/* Sticky Note */}
                <button onClick={() => setActiveTool('note')} title="Sticky Note (N)"
                  className={`flex items-center rounded-lg transition-colors ${
                    toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
                  } ${
                    activeTool === 'note'
                      ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                      : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                  }`}>
                  <StickyNoteIcon size={toolbarExpanded ? 15 : 16} />
                  {toolbarExpanded && (
                    <>
                      <span className="text-xs truncate">Sticky Note</span>
                      <span className="ml-auto text-[10px] opacity-40">N</span>
                    </>
                  )}
                </button>
              </>
            )}

            {/* ── Divider before panel toggles ── */}
            <div className={`${toolbarExpanded ? 'w-full' : 'w-6'} h-px bg-white/[0.06] my-1 self-center`} />

            {/* ── Panel Toggles ── */}

            {/* Layers panel */}
            <button onClick={() => setLayersPanelOpen(prev => !prev)} title="Layers"
              className={`flex items-center rounded-lg transition-colors ${
                toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
              } ${
                layersPanelOpen
                  ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                  : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
              }`}>
              <Layers size={toolbarExpanded ? 15 : 16} />
              {toolbarExpanded && (
                <span className="text-xs truncate">Layers</span>
              )}
            </button>

            {/* Comments panel */}
            <button onClick={() => setCommentsPanelOpen(prev => !prev)} title="Comments panel"
              className={`relative flex items-center rounded-lg transition-colors ${
                toolbarExpanded ? 'gap-2 px-2.5 py-2 w-full' : 'justify-center p-1.5'
              } ${
                commentsPanelOpen
                  ? 'bg-[#14B8A6]/15 text-[#14B8A6] ring-1 ring-inset ring-[#14B8A6]/30'
                  : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
              }`}>
              <MessageCircle size={toolbarExpanded ? 15 : 16} />
              {toolbarExpanded && (
                <span className="text-xs truncate">Comments</span>
              )}
              {commentThreads.length > 0 && (
                <span className={`${toolbarExpanded ? 'ml-auto' : 'absolute -top-1 -right-1'} min-w-[14px] h-[14px] flex items-center justify-center px-0.5 text-[8px] font-bold bg-[#14B8A6] text-white rounded-full`}>
                  {commentThreads.length > 99 ? '99+' : commentThreads.length}
                </span>
              )}
            </button>

            {/* ── Undo / Redo / Rotate pinned at bottom ── */}
            <div className="mt-auto" />
            <div className={`${toolbarExpanded ? 'w-full' : 'w-6'} h-px bg-white/[0.06] my-1 self-center`} />
            <div className={`flex ${toolbarExpanded ? 'gap-1 justify-center' : 'flex-col gap-0.5 items-center'}`}>
              <button onClick={undo} disabled={!canUndo} className="p-1.5 rounded-lg text-white/30 hover:text-white/60 disabled:text-white/10 transition-colors" title="Undo (Ctrl+Z)">
                <Undo2 size={14} />
              </button>
              <button onClick={redo} disabled={!canRedo} className="p-1.5 rounded-lg text-white/30 hover:text-white/60 disabled:text-white/10 transition-colors" title="Redo (Ctrl+Shift+Z)">
                <Redo2 size={14} />
              </button>
              <button onClick={() => rotatePage(-90)} className="p-1.5 rounded-lg text-white/30 hover:text-white/60 transition-colors" title="Rotate CCW">
                <RotateCcw size={14} />
              </button>
              <button onClick={() => rotatePage(90)} className="p-1.5 rounded-lg text-white/30 hover:text-white/60 transition-colors" title="Rotate CW">
                <RotateCw size={14} />
              </button>
            </div>
          </div>
        )}
      </div>

      {textPage && textTarget && pageRefsMap.current.has(textPage) && createPortal(<>
        {!isMobile && textField}
        {textTarget.type === 'callout' && selectedAnnIds.size <= 1 &&
          <ArrowHandles points={textTarget.arrows ?? []} zoom={zoom}
            selected={selectedArrowIdx} select={setSelectedArrowIdx} remove={removeArrow}
            toPoint={e => getPointForPage(textPage, e)} move={moveArrows} />}
      </>, pageRefsMap.current.get(textPage)!.container)}

      {/* ── Floating text selection toolbar ────────── */}
      {selectTextToolbar && (() => {
        const activeCanvas = pageRefsMap.current.get(activePageRef.current)?.annCanvas
        if (!activeCanvas) return null
        const canvasRect = activeCanvas.getBoundingClientRect()
        const screenX = canvasRect.left + selectTextToolbar.docPos.x * zoom
        const screenY = canvasRect.top + selectTextToolbar.docPos.y * zoom
        const clampedX = Math.max(80, Math.min(window.innerWidth - 80, screenX))
        const clampedY = Math.max(8, screenY - 44)
        return (
          <div
            style={{ position: 'fixed', left: clampedX, top: clampedY, transform: 'translateX(-50%)', zIndex: 50 }}
            className="flex items-center gap-0.5 px-1 py-0.5 bg-[#1e1e2e] border border-white/10 rounded-lg shadow-lg"
          >
            <button
              title="Highlight"
              onClick={() => {
                const ann: Annotation = {
                  id: genId(), createdAt: Date.now(), type: 'highlighter',
                  points: [{ x: 0, y: 0 }], color: '#FFFF00', strokeWidth: 0,
                  opacity: 0.4, fontSize, rects: [...selectTextToolbar.rects],
                }
                commitAnnotation(ann)
                setSelectTextToolbar(null)
                redrawAll()
              }}
              className="p-1.5 text-white/80 hover:bg-white/10 rounded text-xs"
            >
              <Highlighter size={14} />
            </button>
            <button
              title="Strikethrough"
              onClick={() => {
                const ann: Annotation = {
                  id: genId(), createdAt: Date.now(), type: 'highlighter',
                  points: [{ x: 0, y: 0 }], color: '#FF0000', strokeWidth: 0,
                  opacity: 1, fontSize, rects: [...selectTextToolbar.rects],
                  strikethrough: true,
                }
                commitAnnotation(ann)
                setSelectTextToolbar(null)
                redrawAll()
              }}
              className="p-1.5 text-white/80 hover:bg-white/10 rounded text-xs"
            >
              <Strikethrough size={14} />
            </button>
            <button
              title="Copy text"
              onClick={() => {
                const text = selectTextToolbar.items.map(i => i.text).join(' ')
                navigator.clipboard.writeText(text).then(() => addToast({ type: 'success', message: 'Copied to clipboard' })).catch(() => {})
                setSelectTextToolbar(null)
                redrawAll()
              }}
              className="p-1.5 text-white/80 hover:bg-white/10 rounded text-xs"
            >
              <TextSelect size={14} />
            </button>
          </div>
        )
      })()}

      {/* ── OCR Region result popup ── */}
      {(ocrRegionResult || ocrRegionScanning) && (() => {
        const targetPage = ocrRegionResult?.pageNum ?? activePageRef.current
        const activeCanvas = pageRefsMap.current.get(targetPage)?.annCanvas
        if (!activeCanvas) return null
        const canvasRect = activeCanvas.getBoundingClientRect()
        const rect = ocrRegionResult?.rect ?? ocrRegionPreviewRef.current
        if (!rect) return null
        const screenX = canvasRect.left + (rect.x + rect.w / 2) * zoom
        const screenY = canvasRect.top + (rect.y + rect.h) * zoom + 8
        const clampedX = Math.max(120, Math.min(window.innerWidth - 120, screenX))
        const clampedY = Math.max(8, Math.min(window.innerHeight - 60, screenY))
        return (
          <div
            style={{ position: 'fixed', left: clampedX, top: clampedY, transform: 'translateX(-50%)', zIndex: 50 }}
            className="bg-[#1e1e2e] border border-white/10 rounded-lg shadow-lg max-w-[320px]"
          >
            {ocrRegionScanning ? (
              <div className="px-3 py-2 flex items-center gap-2">
                <div className="w-3 h-3 border-2 border-[#14B8A6] border-t-transparent rounded-full animate-spin" />
                <span className="text-xs text-white/60">Scanning region...</span>
              </div>
            ) : ocrRegionResult ? (
              <div className="flex flex-col">
                <div className="px-3 py-2 max-h-[200px] overflow-y-auto">
                  <p className="text-xs text-white/80 whitespace-pre-wrap select-all">{ocrRegionResult.text}</p>
                </div>
                <div className="flex items-center gap-1 px-2 py-1.5 border-t border-white/[0.08]">
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(ocrRegionResult.text)
                        .then(() => addToast({ type: 'success', message: 'Copied to clipboard' }))
                        .catch(() => {})
                    }}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] text-white/70 hover:text-white hover:bg-white/10 rounded transition-colors"
                  >
                    <TextSelect size={12} /> Copy
                  </button>
                  <button
                    onClick={() => {
                      setOcrRegionResult(null)
                      ocrRegionPreviewRef.current = null
                      redrawPage(targetPage)
                    }}
                    className="px-2 py-1 text-[11px] text-white/40 hover:text-white/70 hover:bg-white/10 rounded transition-colors"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )
      })()}

      {/* ── Compact status bar ────────────────────── */}
      {!focusMode && (
      <div className="flex items-center justify-between px-3 py-1.5 border-t border-white/[0.06] flex-shrink-0">
        {/* Left: file info */}
        <div className="flex items-center gap-1.5 text-[10px] text-white/30 min-w-0">
          <span className="truncate max-w-[160px]">{pdfFile.name}</span>
          <span>{formatFileSize(pdfFile.size)}</span>
          {currentRotation !== 0 && <span>{currentRotation}°</span>}
        </div>

        {/* Right: annotations + hint */}
        <div className="flex items-center justify-end gap-1 text-[10px] text-white/25 min-w-0">
          <span>{(annotations[currentPage] || []).length} ann</span>
          {(measurements[currentPage] || []).length > 0 && (
            <span>· {(measurements[currentPage] || []).length} meas</span>
          )}
          <span className="truncate">· {
            editingTextId ? (isMobile ? 'Tap Done to finish' : 'Ctrl+Enter or Esc to finish') :
            selectedAnn?.type === 'callout' ? 'Drag the box to move · Drag an arrow tip to aim' :
            selectedAnnId ? 'Arrows nudge · Del delete · Right-click menu' :
            activeTool === 'select' ? 'Click to select · Ctrl+A all' :
            activeTool === 'text' ? (isTouchDevice ? 'Tap to type' : 'Click to type · Drag to size') :
            activeTool === 'callout' ? (isTouchDevice ? 'Tap to place' : 'Click or drag to place · Add arrow to point') :
            activeTool === 'cloud' || activeTool === 'polygon' ? `${currentPtsRef.current.length} pts · Dbl-click close` :
            activeTool === 'measure' ? (
              measureMode === 'distance' ? 'Click two points' :
              measureMode === 'polylength' ? 'Click to add points · Double-click to finish' :
              measureMode === 'area' ? 'Click to add vertices · Double-click to close' :
              measureMode === 'count' ? (activeCountGroup ? 'Click to place marker' : 'Create a count group first') :
              'Click two points'
            ) :
            activeTool === 'textHighlight' ? 'Drag to highlight' :
            activeTool === 'stamp' ? `${activeStampPreset.label === 'DATE' ? new Date().toLocaleDateString() : activeStampPreset.label} · click to place` :
            activeTool === 'crop' ? 'Drag to set crop region' :
            activeTool === 'imageStamp' ? (pendingImageRef.current ? 'Click to place image' : 'Select an image file') :
            activeTool === 'ocrRegion' ? 'Drag to scan text in region' :
            activeTool === 'note' ? 'Click to place a sticky note' :
            (activeTool === 'rectangle' || activeTool === 'circle')
              ? 'Shift = constrain, Alt = from center' :
            (activeTool === 'line' || activeTool === 'arrow')
              ? 'Shift to snap angles' :
            'Ctrl+scroll zoom'
          }</span>
        </div>
      </div>
      )}

      {/* ── Calibration modal ───────────────────────── */}
      <Modal open={calibrateModalOpen} onClose={() => setCalibrateModalOpen(false)} title="Calibrate Measurement" width="sm">
        {(() => {
          const m = calibrateMeasureId
            ? (measurements[currentPage] || []).find(ms => ms.id === calibrateMeasureId)
            : null
          const pxDist = m ? Math.hypot(m.endPt.x - m.startPt.x, m.endPt.y - m.startPt.y) : 0
          const parsedVal = parseFloat(calibrateValue)
          const isValid = !isNaN(parsedVal) && parsedVal > 0 && pxDist > 0
          const showError = calibrateValue.length > 0 && !isValid
          return (
            <div className="flex flex-col gap-4">
              <p className="text-sm text-white/60">
                This measurement is <span className="text-white font-medium">{pxDist.toFixed(1)} px</span>.
                Enter the real-world distance it represents:
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0.01}
                  step="any"
                  value={calibrateValue}
                  onChange={e => setCalibrateValue(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && isValid) {
                      setCalibration({ pixelsPerUnit: pxDist / parsedVal, unit: calibrateUnit })
                      setCalibrateModalOpen(false)
                    }
                  }}
                  placeholder="e.g. 12"
                  className={`flex-1 px-3 py-2 text-sm bg-dark-surface border rounded-lg text-white placeholder:text-white/30 focus:outline-none ${
                    showError ? 'border-red-500/50 focus:border-red-500' : 'border-white/[0.1] focus:border-[#14B8A6]/50'
                  }`}
                  autoFocus
                />
                <select
                  value={calibrateUnit}
                  onChange={e => setCalibrateUnit(e.target.value)}
                  className="px-2 py-2 text-sm bg-dark-surface border border-white/[0.1] rounded-lg text-white"
                >
                  <option value="in">inches</option>
                  <option value="ft">feet</option>
                  <option value="mm">mm</option>
                  <option value="cm">cm</option>
                  <option value="m">meters</option>
                </select>
              </div>
              {showError && (
                <p className="text-xs text-red-400">Enter a positive number greater than 0</p>
              )}
              <div className="flex items-center justify-between">
                {calibration.pixelsPerUnit !== null && (
                  <button
                    onClick={() => {
                      setCalibration({ pixelsPerUnit: null, unit: 'in' })
                      setCalibrateModalOpen(false)
                    }}
                    className="text-xs text-red-400 hover:text-red-300 transition-colors"
                  >
                    Reset Calibration
                  </button>
                )}
                <div className="flex-1" />
                <button
                  disabled={!isValid}
                  onClick={() => {
                    if (isValid) {
                      setCalibration({ pixelsPerUnit: pxDist / parsedVal, unit: calibrateUnit })
                      setCalibrateModalOpen(false)
                    }
                  }}
                  className="px-4 py-1.5 text-sm bg-[#14B8A6] text-white rounded-lg hover:bg-[#14B8A6]/80 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Apply
                </button>
              </div>
            </div>
          )
        })()}
      </Modal>

      {/* ── Count Group creation modal ── */}
      <Modal open={countGroupModalOpen} onClose={() => setCountGroupModalOpen(false)} title="New Count Group" width="sm">
        <div className="flex flex-col gap-4">
          <p className="text-sm text-white/60">Create a named group to count items (e.g., doors, outlets, fixtures).</p>
          <input
            type="text"
            value={countGroupLabel}
            onChange={e => setCountGroupLabel(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && countGroupLabel.trim()) {
                const newGroup: CountGroup = { id: genId(), label: countGroupLabel.trim(), color: countGroupColor, points: [], page: currentPage }
                setCountGroups(prev => ({ ...prev, [currentPage]: [...(prev[currentPage] || []), newGroup] }))
                setActiveCountGroup(newGroup.id)
                setCountGroupLabel('')
                setCountGroupModalOpen(false)
              }
            }}
            placeholder="e.g. Doors, Outlets, Sprinklers"
            className="px-3 py-2 text-sm bg-dark-surface border border-white/[0.1] rounded-lg text-white placeholder:text-white/30 focus:outline-none focus:border-[#14B8A6]/50"
            autoFocus
          />
          <div className="flex items-center gap-2">
            <span className="text-xs text-white/60">Color:</span>
            {['#EF4444', '#14B8A6', '#EAB308', '#22C55E', '#3B82F6', '#8B5CF6', '#EC4899'].map(c => (
              <button key={c} onClick={() => setCountGroupColor(c)}
                className={`w-6 h-6 rounded-full border-2 transition-colors ${countGroupColor === c ? 'border-white' : 'border-transparent'}`}
                style={{ backgroundColor: c }} />
            ))}
          </div>
          <div className="flex justify-end">
            <button
              disabled={!countGroupLabel.trim()}
              onClick={() => {
                if (!countGroupLabel.trim()) return
                const newGroup: CountGroup = { id: genId(), label: countGroupLabel.trim(), color: countGroupColor, points: [], page: currentPage }
                setCountGroups(prev => ({ ...prev, [currentPage]: [...(prev[currentPage] || []), newGroup] }))
                setActiveCountGroup(newGroup.id)
                setCountGroupLabel('')
                setCountGroupModalOpen(false)
              }}
              className="px-4 py-1.5 text-sm bg-[#14B8A6] text-white rounded-lg hover:bg-[#14B8A6]/80 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
              Create Group
            </button>
          </div>
        </div>
      </Modal>

      {/* ── Eraser cursor overlay — positioned via ref to avoid re-renders on mousemove ── */}
      <div
        ref={eraserCursorDivRef}
        className="pointer-events-none fixed border-2 border-white/60 rounded-full mix-blend-difference z-40"
        style={{ display: 'none' }}
      />

      {/* ── Hover Tooltip — position updated via ref to avoid re-renders on mousemove ── */}
      {hoveredAnnId && !editingTextId && activeTool === 'select' && (() => {
        const ann = annPageMap.get(hoveredAnnId) !== undefined
          ? (annotations[annPageMap.get(hoveredAnnId)!] || []).find(a => a.id === hoveredAnnId)
          : null
        if (!ann) return null
        const label = annLabel(ann)
        const opacityNote = ann.opacity < 1 ? ` · ${Math.round(ann.opacity * 100)}%` : ''
        return (
          <div
            ref={tooltipDivRef}
            className="fixed z-50 pointer-events-none bg-[#001a24] border border-white/10 text-xs text-white/70 px-2 py-1 rounded shadow-lg"
            style={{ left: hoverPosRef.current.x + 14, top: hoverPosRef.current.y - 28 }}
          >
            {label}{opacityNote}
          </div>
        )
      })()}

      {/* ── Context Menu ── */}
      {contextMenu && (() => {
        const { annId, pageNum: cmPageNum } = contextMenu
        const cmAnn = (annotations[cmPageNum] || []).find(a => a.id === annId)
        if (!cmAnn) return null

        const doAction = (fn: () => void) => { fn(); setContextMenu(null) }

        const bringToFront = () => {
          const pageAnns = annotations[cmPageNum] || []
          const idx = pageAnns.findIndex(a => a.id === annId)
          if (idx < 0 || idx === pageAnns.length - 1) return
          const next = [...pageAnns]
          next.push(next.splice(idx, 1)[0])
          const result = { ...annotations, [cmPageNum]: next }
          setAnnotations(result); pushHistory(result)
        }
        const sendToBack = () => {
          const pageAnns = annotations[cmPageNum] || []
          const idx = pageAnns.findIndex(a => a.id === annId)
          if (idx <= 0) return
          const next = [...pageAnns]
          next.unshift(next.splice(idx, 1)[0])
          const result = { ...annotations, [cmPageNum]: next }
          setAnnotations(result); pushHistory(result)
        }
        const duplicate = () => {
          const dup: Annotation = { ...structuredClone(cmAnn), id: genId(), createdAt: Date.now(), points: cmAnn.points.map(p => ({ x: p.x + 20, y: p.y + 20 })), arrows: cmAnn.arrows?.map(p => ({ x: p.x + 20, y: p.y + 20 })) }
          commitAnnotation(dup); setSelectedAnnId(dup.id)
        }
        const del = () => { removeAnnotation(annId, cmPageNum); setSelectedAnnId(null) }
        const copyStyle = () => { copiedStyleRef.current = { color: cmAnn.color, strokeWidth: cmAnn.strokeWidth, opacity: cmAnn.opacity, fontFamily: cmAnn.fontFamily, fontSize: cmAnn.fontSize, bold: cmAnn.bold, italic: cmAnn.italic } }
        const pasteStyle = () => {
          const s = copiedStyleRef.current; if (!s) return
          updateAnnotation(annId, s, cmPageNum)
        }

        const isTextType = cmAnn.type === 'text' || cmAnn.type === 'callout'
        const editText = () => {
          if (!isTextType) return
          setSelectedAnnId(annId)
          setActiveTool(cmAnn.type === 'callout' ? 'callout' : 'text')
          enterEditMode(annId)
        }

        return (
          <div
            ref={contextMenuRef}
            className="fixed z-50 bg-[#001a24] border border-white/10 rounded-lg shadow-xl py-1 min-w-[160px]"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            {isTextType && (
              <>
                <button onClick={() => doAction(editText)}
                  className="w-full flex items-center justify-between px-3 py-1.5 text-xs text-white/70 hover:text-white hover:bg-white/[0.06]">
                  <span>Edit Text</span>
                  <span className="text-white/25 text-[10px]">E</span>
                </button>
                <div className="h-px bg-white/[0.08] my-1" />
              </>
            )}
            {([
              { label: 'Duplicate', hint: 'Ctrl+D', action: duplicate, cls: 'text-white/70 hover:text-white' },
              { label: 'Delete', hint: 'Del', action: del, cls: 'text-red-400 hover:text-red-300' },
            ] as { label: string; hint: string; action: () => void; cls: string }[]).map(({ label, hint, action, cls }) => (
              <button key={label} onClick={() => doAction(action)}
                className={`w-full flex items-center justify-between px-3 py-1.5 text-xs hover:bg-white/[0.06] ${cls}`}>
                <span>{label}</span>
                <span className="text-white/25 text-[10px]">{hint}</span>
              </button>
            ))}
            <div className="h-px bg-white/[0.08] my-1" />
            {([
              { label: 'Bring to Front', hint: 'Ctrl+]', action: bringToFront },
              { label: 'Send to Back', hint: 'Ctrl+[', action: sendToBack },
            ] as { label: string; hint: string; action: () => void }[]).map(({ label, hint, action }) => (
              <button key={label} onClick={() => doAction(action)}
                className="w-full flex items-center justify-between px-3 py-1.5 text-xs text-white/70 hover:text-white hover:bg-white/[0.06]">
                <span>{label}</span>
                <span className="text-white/25 text-[10px]">{hint}</span>
              </button>
            ))}
            {/* Move to Layer submenu — only show if 2+ layers */}
            {layers.length >= 2 && (() => {
              const currentLayerId = cmAnn.layerId || 'default'
              const otherLayers = layers.filter(l => l.id !== currentLayerId)
              if (otherLayers.length === 0) return null
              return (
                <>
                  <div className="h-px bg-white/[0.08] my-1" />
                  <div className="px-3 py-1 text-[10px] text-white/30 font-medium">Move to Layer</div>
                  {otherLayers.map(targetLayer => (
                    <button
                      key={targetLayer.id}
                      onClick={() => doAction(() => {
                        updateAnnotation(annId, { layerId: targetLayer.id }, cmPageNum)
                      })}
                      className="w-full flex items-center gap-2 px-4 py-1.5 text-xs text-white/70 hover:text-white hover:bg-white/[0.06]"
                    >
                      <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: targetLayer.color }} />
                      <span>{targetLayer.name}</span>
                    </button>
                  ))}
                </>
              )
            })()}
            <div className="h-px bg-white/[0.08] my-1" />
            <button onClick={() => doAction(() => {
              const refs = pageRefsMap.current.get(cmPageNum)
              if (!refs || !cmAnn.points[0]) return
              const rect = refs.annCanvas.getBoundingClientRect()
              const sx = rect.left + cmAnn.points[0].x * zoom
              const sy = rect.top + cmAnn.points[0].y * zoom
              setChatBubbleTarget({ annotationId: annId, position: { x: sx, y: sy } })
            })} className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-white/70 hover:text-white hover:bg-white/[0.06]">
              <MessageCircle size={11} />
              <span>Add Comment</span>
            </button>
            <div className="h-px bg-white/[0.08] my-1" />
            <button onClick={() => doAction(() => {
              const rangeStr = prompt('Duplicate to pages (e.g. "2-5, 8, All"):')
              if (!rangeStr) return
              const total = pdfFileRef.current?.pageCount ?? 1
              let pages: number[]
              if (rangeStr.trim().toLowerCase() === 'all') {
                pages = Array.from({ length: total }, (_, i) => i + 1).filter(p => p !== cmPageNum)
              } else {
                const { pages: parsed } = validatePageRange(rangeStr, total)
                pages = parsed.filter(p => p !== cmPageNum)
              }
              if (pages.length === 0) return
              const next = { ...annotations }
              for (const targetPage of pages) {
                const dup: Annotation = { ...structuredClone(cmAnn), id: genId(), createdAt: Date.now() }
                next[targetPage] = [...(next[targetPage] || []), dup]
              }
              setAnnotations(next); pushHistory(next)
              addToast({ type: 'success', message: `Duplicated to ${pages.length} page${pages.length !== 1 ? 's' : ''}` })
            })} className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-white/70 hover:text-white hover:bg-white/[0.06]">
              <Copy size={11} />
              <span>Duplicate to Pages...</span>
            </button>
            <div className="h-px bg-white/[0.08] my-1" />
            <button onClick={() => doAction(copyStyle)} className="w-full text-left px-3 py-1.5 text-xs text-white/70 hover:text-white hover:bg-white/[0.06]">Copy Style</button>
            <button onClick={() => doAction(pasteStyle)} disabled={!copiedStyleRef.current} className="w-full text-left px-3 py-1.5 text-xs text-white/70 hover:text-white hover:bg-white/[0.06] disabled:opacity-40">Paste Style</button>
          </div>
        )
      })()}

      {/* ── Annotation List Panel ── */}
      {annListOpen && pdfFile && (
        <div className="fixed right-12 top-[80px] z-40 w-52 max-h-[60vh] bg-[#001a24] border border-white/10 rounded-lg shadow-xl flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 border-b border-white/[0.06]">
            <span className="text-xs font-medium text-white/70">Annotations</span>
            <button onClick={() => setAnnListOpen(false)} className="text-white/40 hover:text-white"><X size={12} /></button>
          </div>
          <div className="overflow-y-auto flex-1 py-1">
            {Object.entries(annotations).filter(([, anns]) => anns.length > 0).length === 0 ? (
              <div className="px-3 py-4 text-xs text-white/30 text-center">No annotations</div>
            ) : (
              Object.entries(annotations)
                .sort(([a], [b]) => Number(a) - Number(b))
                .map(([pageStr, anns]) => anns.length === 0 ? null : (
                  <div key={pageStr}>
                    <div className="px-3 py-1 text-[10px] text-white/30 font-medium">Page {pageStr} ({anns.length})</div>
                    {anns.map(ann => (
                      <div
                        key={ann.id}
                        className={`group flex items-center gap-1 px-2 py-1 hover:bg-white/[0.06] transition-colors ${selectedAnnId === ann.id ? 'bg-white/[0.04]' : ''}`}
                      >
                        <button
                          onClick={() => {
                            navigateToPage(Number(pageStr))
                            setSelectedAnnId(ann.id)
                            setActiveTool('select')
                          }}
                          className={`flex-1 text-left text-xs flex items-center gap-1.5 min-w-0 ${selectedAnnId === ann.id ? 'text-[#14B8A6]' : 'text-white/60'}`}
                        >
                          <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ backgroundColor: ann.color }} />
                          <span className="truncate">{annLabel(ann)}</span>
                        </button>
                        <button
                          onClick={() => { removeAnnotation(ann.id, Number(pageStr)); if (selectedAnnId === ann.id) setSelectedAnnId(null) }}
                          title="Delete annotation"
                          className="opacity-0 group-hover:opacity-100 p-0.5 text-white/30 hover:text-red-400 transition-all flex-shrink-0"
                        >
                          <X size={10} />
                        </button>
                      </div>
                    ))}
                  </div>
                ))
            )}
          </div>
        </div>
      )}

      {/* ── Chat Bubble ── */}
      {chatBubbleTarget && userProfileRef.current && (
        <ChatBubble
          thread={commentThreads.find(t => t.annotationId === chatBubbleTarget.annotationId) ?? null}
          annotationId={chatBubbleTarget.annotationId}
          userProfile={userProfileRef.current}
          position={chatBubbleTarget.position}
          onAddComment={handleAddComment}
          onStatusChange={handleStatusChange}
          onClose={() => setChatBubbleTarget(null)}
        />
      )}

      {/* ── Comments Panel ── */}
      {/* ── Layers Panel ── */}
      {layersPanelOpen && (() => {
        // Count annotations per layer (across all pages)
        const layerCounts = new Map<string, number>()
        for (const pageAnns of Object.values(annotations)) {
          for (const ann of pageAnns) {
            const lid = ann.layerId || 'default'
            layerCounts.set(lid, (layerCounts.get(lid) ?? 0) + 1)
          }
        }
        return (
        <div className="fixed top-20 right-14 w-56 bg-[#001a24] border border-white/[0.1] rounded-lg shadow-2xl z-50 overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 border-b border-white/[0.06]">
            <span className="text-xs font-semibold text-white/70">Layers</span>
            <button onClick={() => {
              const id = crypto.randomUUID()
              const maxNum = layers.reduce((max, l) => {
                const m = l.name.match(/^Layer (\d+)$/)
                return m ? Math.max(max, parseInt(m[1], 10)) : max
              }, 0)
              const name = `Layer ${maxNum + 1}`
              setLayers(prev => [...prev, { id, name, visible: true, color: '#3B82F6' }])
            }} className="p-0.5 text-white/40 hover:text-white rounded" title="Add layer">
              <Plus size={12} />
            </button>
          </div>
          <div className="max-h-[240px] overflow-y-auto">
            {layers.map(layer => (
              <LayerRow
                key={layer.id}
                layer={layer}
                isActive={activeLayerId === layer.id}
                annotationCount={layerCounts.get(layer.id) ?? 0}
                onSetActive={() => setActiveLayerId(layer.id)}
                onToggleVisibility={() => setLayers(prev => prev.map(l => l.id === layer.id ? { ...l, visible: !l.visible } : l))}
                onDelete={() => {
                  // Reassign all annotations in this layer to 'default'
                  const next: PageAnnotations = {}
                  for (const [page, pageAnns] of Object.entries(annotations)) {
                    next[Number(page)] = pageAnns.map(a =>
                      a.layerId === layer.id ? { ...a, layerId: 'default' } : a
                    )
                  }
                  setAnnotations(next)
                  pushHistory(next)
                  setLayers(prev => prev.filter(l => l.id !== layer.id))
                  if (activeLayerId === layer.id) setActiveLayerId('default')
                }}
                onRename={(newName) => setLayers(prev => prev.map(l => l.id === layer.id ? { ...l, name: newName } : l))}
                onColorChange={(newColor) => setLayers(prev => prev.map(l => l.id === layer.id ? { ...l, color: newColor } : l))}
              />
            ))}
          </div>
        </div>
        )
      })()}

      <CommentsPanel
        isOpen={commentsPanelOpen}
        onClose={() => setCommentsPanelOpen(false)}
        threads={commentThreads}
        stickyNotes={stickyNotes}
        annotations={annotations}
        onSelectThread={handleSelectThread}
        onStatusChange={handleStatusChange}
      />

      {/* ── Export Modal ── */}
      <ExportModal
        isOpen={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        onExport={async (mode) => {
          setExportModalOpen(false)
          if (mode === 'final') {
            await handleExport()
          } else {
            // For Review: export with flattened annotations + embedded metadata
            if (editingTextId) commitTextEditing()
            setIsExporting(true)
            setExportError(null)
            try {
              // Write the preview and edit data in a single serialization.
              const reviewBytes = await buildAnnotatedPdfBytes({
                pdfFile, annotations, layers, pageRotations, measurements, polyMeasurements, countGroups, calibration, cropRegions,
                review: { commentThreads, stickyNotes },
              })
              const blob = new Blob([reviewBytes], { type: 'application/pdf' })
              const fileName = `${pdfFile.name.replace(/\.pdf$/i, '')}-review.pdf`
              const pickerResult = await saveWithPicker(blob, fileName, {
                description: 'PDF Document', accept: { 'application/pdf': ['.pdf'] },
              })
              if (pickerResult === 'cancelled') return
              if (pickerResult === 'fallback') downloadBlob(blob, fileName)
              addToast({ type: 'success', message: 'PDF exported for review' })
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : 'Unknown error'
              setExportError(`Export failed: ${msg}`)
            } finally {
              setIsExporting(false)
            }
          }
        }}
        fileName={pdfFile.name}
        hasComments={commentThreads.length > 0}
        isExporting={isExporting}
        annotationCount={totalAnnotationCount}
        commentCount={commentThreads.reduce((sum, t) => sum + t.comments.length, 0)}
      />

      {/* ── Email Modal ── */}
      <EmailModal
        isOpen={emailModalOpen}
        onClose={() => setEmailModalOpen(false)}
        onSend={async (recipients, subject, body) => {
          setEmailModalOpen(false)
          // Export the PDF first, then trigger email
          setIsExporting(true)
          try {
            const flatBytes = await buildAnnotatedPdfBytes({
              pdfFile, annotations, layers, pageRotations, measurements, polyMeasurements, countGroups,
              calibration, cropRegions,
            })
            const blob = new Blob([flatBytes], { type: 'application/pdf' })
            sendAnnotatedPDF(recipients, subject, body, blob, pdfFile.name.replace('.pdf', '-annotated.pdf'))
          } catch {
            // Fallback: just open mailto without attachment
            const mailto = `mailto:${recipients.join(',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
            window.open(mailto, '_blank')
          } finally {
            setIsExporting(false)
          }
        }}
        fileName={pdfFile.name}
      />

      {/* ── Markups List Panel (bottom) ── */}
      {markupsListOpen && pdfFile && (
        <MarkupsList
          annotations={annotations}
          layers={layers}
          commentThreads={commentThreads}
          selectedId={selectedAnnId}
          onSelectAnnotation={(id: string, page: number) => {
            navigateToPage(page)
            setSelectedAnnId(id)
          }}
          onDeleteAnnotation={(id: string, page: number) => {
            removeAnnotation(id, page)
            if (selectedAnnId === id) setSelectedAnnId(null)
          }}
          onExportCSV={() => {
            // Build CSV from all annotations
            const rows: string[] = ['#,Type,Page,Label,Color,Status']
            let idx = 0
            for (const [pageStr, anns] of Object.entries(annotations)) {
              for (const ann of anns) {
                idx++
                const thread = commentThreads.find(t => t.annotationId === ann.id)
                rows.push(`${idx},${ann.type},${pageStr},"${(ann.text || ann.type).replace(/"/g, '""')}",${ann.color},${thread?.status || 'none'}`)
              }
            }
            const csv = rows.join('\n')
            downloadBlob(new Blob([csv], { type: 'text/csv' }), `markups-${pdfFile.name.replace('.pdf', '')}.csv`)
            addToast({ type: 'success', message: 'Markups exported as CSV' })
          }}
        />
      )}

      {/* ── Bookmarks Panel ── */}
      {bookmarksOpen && bookmarks.length > 0 && (
        <div className="fixed left-12 top-[80px] z-40 w-56 max-h-[60vh] bg-[#001a24] border border-white/10 rounded-lg shadow-xl flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 border-b border-white/[0.06]">
            <span className="text-xs font-medium text-white/70">Bookmarks</span>
            <button onClick={() => setBookmarksOpen(false)} className="text-white/40 hover:text-white"><X size={12} /></button>
          </div>
          <div className="overflow-y-auto flex-1 py-1">
            {bookmarks.map((bm, i) => (
              <div key={i}>
                <button
                  onClick={() => { navigateToPage(bm.pageNum); setBookmarksOpen(false) }}
                  className="w-full text-left px-3 py-1.5 text-xs text-white/60 hover:text-white hover:bg-white/[0.06] truncate"
                  title={`Page ${bm.pageNum}`}
                >
                  {bm.title}
                </button>
                {bm.children.map((child, j) => (
                  <button
                    key={j}
                    onClick={() => { navigateToPage(child.pageNum); setBookmarksOpen(false) }}
                    className="w-full text-left pl-6 pr-3 py-1 text-[11px] text-white/40 hover:text-white/70 hover:bg-white/[0.04] truncate"
                    title={`Page ${child.pageNum}`}
                  >
                    {child.title}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Tool Presets Panel ── */}
      {presetsOpen && (
        <div className="fixed right-12 top-[80px] z-40 w-56 bg-[#001a24] border border-white/10 rounded-lg shadow-xl flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 border-b border-white/[0.06]">
            <span className="text-xs font-medium text-white/70">Tool Presets</span>
            <button onClick={() => setPresetsOpen(false)} className="text-white/40 hover:text-white"><X size={12} /></button>
          </div>
          <div className="overflow-y-auto max-h-[300px] py-1">
            {toolPresets.length === 0 && (
              <p className="text-[10px] text-white/25 text-center py-4">No presets saved yet</p>
            )}
            {toolPresets.map(preset => (
              <div key={preset.id} className="flex items-center gap-2 px-3 py-1.5 hover:bg-white/[0.04] group">
                <button onClick={() => { applyToolPreset(preset); setPresetsOpen(false) }} className="flex-1 flex items-center gap-2 min-w-0 text-left">
                  <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: preset.color }} />
                  <span className="text-xs text-white/60 truncate">{preset.name}</span>
                  <span className="text-[9px] text-white/25">{preset.toolType}</span>
                </button>
                <button onClick={() => deleteToolPreset(preset.id)} className="opacity-0 group-hover:opacity-100 text-white/20 hover:text-red-400 transition-opacity"><Trash2 size={10} /></button>
              </div>
            ))}
          </div>
          <div className="border-t border-white/[0.06] px-3 py-2">
            <button
              onClick={() => {
                const name = prompt('Preset name:')
                if (name?.trim()) saveToolPreset(name.trim())
              }}
              className="w-full text-center text-[10px] text-[#14B8A6]/60 hover:text-[#14B8A6] py-1"
            >
              + Save Current as Preset
            </button>
          </div>
        </div>
      )}

      {/* ── Compare Mode Overlay ── */}
      {compareOpen && <CompareMode onClose={() => setCompareOpen(false)} />}

      {/* ── Custom Stamp Library ── */}
      {stampLibraryOpen && (
        <StampLibrary
          onSelectStamp={(imageDataUrl, _name) => {
            setStampLibraryOpen(false)
            // Set up the image stamp tool with the selected stamp
            pendingImageRef.current = imageDataUrl
            setActiveTool('imageStamp')
            addToast({ type: 'success', message: 'Click on the PDF to place the stamp' })
          }}
          onClose={() => setStampLibraryOpen(false)}
        />
      )}

      {/* ── Mobile: pull-down top toolbar sheet ── */}
      {isMobile && (
        <MobileTopOverlay
          open={mobileTopOverlayOpen}
          onClose={() => setMobileTopOverlayOpen(false)}
          zoomPct={zoomPct}
          onZoomOut={() => zoomAtCenter(Math.round(Math.max(0.25, zoom - 0.25) * 100) / 100)}
          onZoomIn={() => zoomAtCenter(Math.round(Math.min(4.0, zoom + 0.25) * 100) / 100)}
          onFitToWindow={fitToWindow}
          onOpenFind={() => setFindOpen(true)}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={undo}
          onRedo={redo}
          onRotateCCW={() => rotatePage(-90)}
          onRotateCW={() => rotatePage(90)}
          onEmail={() => setEmailModalOpen(true)}
          onPrint={handlePrint}
          onReport={async () => {
            if (!pdfFile) return
            try {
              const reportBytes = await generateMarkupReport({
                fileName: pdfFile.name,
                pageCount: pdfFile.pageCount,
                pageRefsMap: pageRefsMap.current,
                annotations, measurements, polyMeasurements, countGroups,
                commentThreads, stickyNotes, calibration,
              })
              downloadBlob(new Blob([reportBytes], { type: 'application/pdf' }), `report-${pdfFile.name}`)
            } catch {
              addToast({ type: 'error', message: 'Report failed' })
            }
          }}
          onNew={handleReset}
          onExport={() => setExportModalOpen(true)}
          focusMode={focusMode}
          onToggleFocus={() => {
            const next = !focusMode
            setFocusMode(next)
            if (next && document.documentElement.requestFullscreen) {
              document.documentElement.requestFullscreen().catch(() => {})
            } else if (!next && document.fullscreenElement) {
              document.exitFullscreen().catch(() => {})
            }
          }}
          pageCount={pdfFile.pageCount}
          currentPage={currentPage}
          onNavigateToPage={navigateToPage}
        />
      )}

      {/* ── Mobile: thumbnails sheet ── */}
      {isMobile && (
        <MobileThumbSheet
          open={mobileThumbSheetOpen}
          onClose={() => setMobileThumbSheetOpen(false)}
          pageCount={pdfFile.pageCount}
        >
          {Array.from({ length: pdfFile.pageCount }, (_, i) => i + 1).map(pageNum => (
            <ThumbnailItem
              key={pageNum}
              pageNum={pageNum}
              thumbnail={thumbnails[pageNum]}
              isCurrent={pageNum === currentPage}
              isSelected={pageNum === selectedThumbPage}
              hasAnnotations={(annotations[pageNum] || []).length > 0}
              onVisible={handleThumbVisible}
              onClick={pn => { handleThumbClick(pn); setMobileThumbSheetOpen(false) }}
              onDoubleClick={handleThumbClick}
            />
          ))}
        </MobileThumbSheet>
      )}

      {/* ── Mobile: long-press quick settings popover ── */}
      {isMobile && mobileLongPressPopover && (
        <MobileLongPressPopover
          x={mobileLongPressPopover.x}
          y={mobileLongPressPopover.y}
          tool={mobileLongPressPopover.tool}
          color={color}
          onChangeColor={c => {
            setColor(c)
            addRecentColor(c)
            if (selectedAnnId) updateAnnotation(selectedAnnId, { color: c })
          }}
          strokeWidth={strokeWidth}
          onChangeStrokeWidth={w => {
            setStrokeWidth(w)
            if (selectedAnnId && isShapeAnnSelected) updateAnnotation(selectedAnnId, { strokeWidth: w })
          }}
          opacity={opacity / 100}
          onChangeOpacity={o => {
            setOpacity(Math.round(o * 100))
            if (selectedAnnId) updateAnnotation(selectedAnnId, { opacity: o })
          }}
          onClose={() => setMobileLongPressPopover(null)}
          colorPresets={
            mobileLongPressPopover.tool === 'highlighter' ? HIGHLIGHT_COLORS : ANN_COLORS
          }
        />
      )}

      {/* Hidden file input for Load Progress */}
      <input
        ref={progressFileInputRef}
        type="file"
        accept=".json"
        className="hidden"
        onChange={e => {
          const file = e.target.files?.[0]
          if (file) handleLoadProgress(file)
          e.target.value = ''
        }}
      />
    </div>
  )
}
