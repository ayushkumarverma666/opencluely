const { desktopCapturer, screen } = require('electron');
const logger = require('../core/logger').createServiceLogger('CAPTURE');

class CaptureService {
  constructor() {
    this.isProcessing = false;
  }

  listDisplays() {
    try {
      const displays = screen.getAllDisplays().map(d => ({
        id: d.id,
        bounds: d.bounds,
        size: d.size,
        scaleFactor: d.scaleFactor,
        rotation: d.rotation,
        touchSupport: d.touchSupport || 'unknown'
      }));
      return { success: true, displays };
    } catch (error) {
      logger.error('Failed to list displays', { error: error.message });
      return { success: false, error: error.message };
    }
  }

  /**
   * Capture screenshot and return an image buffer.
   * options: { displayId?: number, area?: { x, y, width, height } }
   */
  async captureAndProcess(options = {}) {
    if (this.isProcessing) throw new Error('Capture already in progress');
    this.isProcessing = true;
    const startTime = Date.now();
    try {
      const { image, metadata } = await this.captureScreenshot(options);

      // Crop if area specified
      let finalImage = image;
      if (options.area && this._isValidArea(options.area)) {
        try {
          finalImage = image.crop(options.area);
        } catch (e) {
          logger.warn('Crop failed, returning full image', { error: e.message, area: options.area });
        }
      }

      // Optimize image for fast OCR / LLM vision:
      // Downscale wide Retina captures so payload is ~150KB-250KB instead of 15MB
      const size = finalImage.getSize();
      if (size && size.width > 1600) {
        const targetWidth = 1600;
        const targetHeight = Math.round(size.height * (1600 / size.width));
        finalImage = finalImage.resize({ width: targetWidth, height: targetHeight, quality: 'better' });
      }

      const buffer = finalImage.toJPEG(85);
      logger.logPerformance('Screenshot capture', startTime, {
        bytes: buffer.length,
        dimensions: finalImage.getSize(),
        format: 'jpeg'
      });

      return {
        imageBuffer: buffer,
        mimeType: 'image/jpeg',
        metadata: {
          timestamp: new Date().toISOString(),
          source: metadata,
          processingTime: Date.now() - startTime
        }
      };
    } finally {
      this.isProcessing = false;
    }
  }

  async captureScreenshot(options = {}) {
    const targetDisplay = this._getTargetDisplay(options.displayId);
    const scaleFactor = targetDisplay.scaleFactor || 1;
    const captureWidth = Math.round((targetDisplay.size?.width || 1920) * scaleFactor);
    const captureHeight = Math.round((targetDisplay.size?.height || 1080) * scaleFactor);

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: captureWidth, height: captureHeight }
    });

    if (sources.length === 0) {
      throw new Error('No screen sources available for capture');
    }

    // Find source matching the target display by id/display_id or size
    let source = sources[0];
    const match = sources.find(s => 
      String(s.display_id) === String(targetDisplay.id) ||
      (s.id && s.id.includes(String(targetDisplay.id)))
    );
    if (match) {
      source = match;
    } else {
      const sizeMatch = sources.find(s => {
        const size = s.thumbnail.getSize();
        return size.width === width && size.height === height;
      });
      if (sizeMatch) source = sizeMatch;
    }

    const image = source.thumbnail;
    if (!image) throw new Error('Failed to capture screen thumbnail');

    logger.debug('Screenshot captured successfully', {
      sourceName: source.name,
      imageSize: image.getSize()
    });

    return {
      image,
      metadata: {
        displayId: targetDisplay.id,
        sourceName: source.name,
        dimensions: image.getSize(),
        captureTime: new Date().toISOString()
      }
    };
  }

  _getTargetDisplay(displayId) {
    const all = screen.getAllDisplays();
    if (!all || all.length === 0) return screen.getPrimaryDisplay();
    if (displayId != null) {
      const found = all.find(d => String(d.id) === String(displayId));
      if (found) return found;
    }
    try {
      const cursor = screen.getCursorScreenPoint();
      const nearest = screen.getDisplayNearestPoint(cursor);
      if (nearest) return nearest;
    } catch (_) {}
    return screen.getPrimaryDisplay();
  }

  _isValidArea(area) {
    return area && Number.isFinite(area.x) && Number.isFinite(area.y) &&
      Number.isFinite(area.width) && Number.isFinite(area.height) &&
      area.width > 0 && area.height > 0;
  }
}

module.exports = new CaptureService();
