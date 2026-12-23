// ============================================================================
// Smart Wallpaper Engine: High-DPI Downscaling, Luminance & Focal Adaptation
// ============================================================================

export interface WallpaperAnalysis {
    dataUrl: string;
    width: number;
    height: number;
    isPortrait: boolean;
    // Perceived luminance 0..255 (ITU-R BT.709)
    luminance: number;
    // Suggested CSS rgb string for subtle accent tinting, e.g. "92, 148, 255"
    dominantRgb: string;
}

/**
 * Downscales an arbitrary user image file to <= 2560px max dimension (preserving
 * crisp Retina quality while shrinking 10MB+ PNGs down to ~220KB WebP) and
 * computes perceived luminance + aspect orientation + vibrant accent hue.
 */
export async function processWallpaperFile(file: File): Promise<WallpaperAnalysis> {
    const bitmapUrl = URL.createObjectURL(file);
    try {
        return await analyzeAndCompressImageSrc(bitmapUrl);
    } finally {
        URL.revokeObjectURL(bitmapUrl);
    }
}

export async function processWallpaperDataUrl(dataUrl: string): Promise<WallpaperAnalysis> {
    return analyzeAndCompressImageSrc(dataUrl);
}

async function analyzeAndCompressImageSrc(src: string): Promise<WallpaperAnalysis> {
    const img = await loadImage(src);
    const maxDim = 2560;
    let targetW = img.naturalWidth || img.width;
    let targetH = img.naturalHeight || img.height;
    if (targetW > maxDim || targetH > maxDim) {
        const ratio = Math.min(maxDim / targetW, maxDim / targetH);
        targetW = Math.max(1, Math.round(targetW * ratio));
        targetH = Math.max(1, Math.round(targetH * ratio));
    }

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D 不可用");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, targetW, targetH);

    // Sample on a tiny 64x64 grid for instant (<2ms) luminance + hue analysis
    const sampleCanvas = document.createElement("canvas");
    sampleCanvas.width = 64;
    sampleCanvas.height = 64;
    const sctx = sampleCanvas.getContext("2d");
    let luminance = 110;
    let dominantRgb = "79, 140, 255";

    if (sctx) {
        sctx.drawImage(canvas, 0, 0, 64, 64);
        const { data } = sctx.getImageData(0, 0, 64, 64);
        let lumSum = 0;
        let rAcc = 0,
            gAcc = 0,
            bAcc = 0,
            weightSum = 0;
        const pixels = data.length / 4;

        for (let i = 0; i < data.length; i += 4) {
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            lumSum += y;

            // Weight vibrant mid-tone pixels to find a pleasant accent hue
            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
            if (sat > 0.22 && y > 35 && y < 225) {
                const w = sat * sat;
                rAcc += r * w;
                gAcc += g * w;
                bAcc += b * w;
                weightSum += w;
            }
        }
        luminance = Math.round(lumSum / Math.max(1, pixels));
        if (weightSum > 2) {
            dominantRgb = `${Math.round(rAcc / weightSum)}, ${Math.round(gAcc / weightSum)}, ${Math.round(bAcc / weightSum)}`;
        }
    }

    // Prefer WebP for compact JSON storage, fallback to JPEG
    let dataUrl = canvas.toDataURL("image/webp", 0.86);
    if (!dataUrl.startsWith("data:image/webp")) {
        dataUrl = canvas.toDataURL("image/jpeg", 0.86);
    }

    return {
        dataUrl,
        width: targetW,
        height: targetH,
        isPortrait: targetH > targetW * 1.05,
        luminance,
        dominantRgb,
    };
}

/**
 * Analyzes an already-saved dataURL on startup so existing user wallpapers also
 * benefit from smart portrait focal framing and contrast protection.
 */
export async function inspectExistingWallpaper(
    dataUrl: string,
): Promise<Pick<WallpaperAnalysis, "isPortrait" | "luminance">> {
    try {
        const img = await loadImage(dataUrl);
        const w = img.naturalWidth || img.width || 16;
        const h = img.naturalHeight || img.height || 9;
        const c = document.createElement("canvas");
        c.width = 32;
        c.height = 32;
        const ctx = c.getContext("2d");
        let lum = 110;
        if (ctx) {
            ctx.drawImage(img, 0, 0, 32, 32);
            const { data } = ctx.getImageData(0, 0, 32, 32);
            let sum = 0;
            for (let i = 0; i < data.length; i += 4) {
                sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
            }
            lum = Math.round(sum / (data.length / 4));
        }
        return { isPortrait: h > w * 1.05, luminance: lum };
    } catch {
        return { isPortrait: false, luminance: 110 };
    }
}

function loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("加载壁纸图片失败"));
        img.src = src;
    });
}

export interface WallpaperRenderOptions {
    dataUrl: string;
    opacityPercent: number; // 5..100
    blurPx: number;         // 0..24
    fitMode: string;        // "cover" | "contain-blur" | "auto"
    posXPercent: number;    // 1..100 horizontal focal point
    posYPercent: number;    // 1..100 vertical focal point
    zoomPercent?: number;   // 100..180 scale %
    isPortrait: boolean;
    luminance: number;
    smartContrast: boolean;
}

export function renderSmartWallpaper(opts: WallpaperRenderOptions) {
    if (!opts.dataUrl) {
        removeSmartWallpaper();
        return;
    }

    let host = document.getElementById("bg-wallpaper-host") as HTMLDivElement | null;
    if (!host) {
        host = document.createElement("div");
        host.id = "bg-wallpaper-host";
        host.style.cssText =
            "position:fixed;inset:0;z-index:-2;pointer-events:none;overflow:hidden;";
        document.body.appendChild(host);
    }

    const alpha = Math.min(100, Math.max(5, opts.opacityPercent)) / 100;
    const blur = Math.min(24, Math.max(0, opts.blurPx));
    const posX = Math.min(100, Math.max(1, opts.posXPercent || 50));
    const posY = Math.min(100, Math.max(1, opts.posYPercent || 32));
    const zoom = Math.min(180, Math.max(100, opts.zoomPercent || 100));
    // Only use contain+ambient when explicitly selected or tall vertical phone wallpaper (h > w*1.15)
    const useContainAmbient =
        opts.fitMode === "contain-blur" || (opts.fitMode === "auto" && opts.isPortrait);
    const bgPos = `${posX}% ${posY}%`;
    const scaleCss =
        zoom > 100
            ? `transform:scale(${(zoom / 100).toFixed(3)});transform-origin:${bgPos};`
            : "";

    const theme = document.documentElement.getAttribute("data-theme") || "dark";
    let scrimCss = "transparent";
    if (opts.smartContrast) {
        // Gentle veil only for extreme mismatch, never muddies character faces!
        if (theme === "dark" && opts.luminance > 165) {
            const strength = Math.min(0.32, ((opts.luminance - 165) / 90) * 0.3 * alpha);
            scrimCss = `rgba(9, 12, 18, ${strength.toFixed(3)})`;
        } else if (theme === "light" && opts.luminance < 75) {
            const strength = Math.min(0.32, ((75 - opts.luminance) / 75) * 0.3 * alpha);
            scrimCss = `rgba(245, 247, 252, ${strength.toFixed(3)})`;
        }
    }

    host.innerHTML = `
        ${
            useContainAmbient
                ? `<div style="position:absolute;inset:-32px;background-image:url(${opts.dataUrl});background-size:cover;background-position:${bgPos};filter:blur(${Math.max(26, blur + 22)}px) saturate(1.15);opacity:${(alpha * 0.72).toFixed(3)};transform:scale(1.08);"></div>`
                : ""
        }
        <div style="position:absolute;inset:${blur > 0 ? -blur * 2 : 0}px;background-image:url(${opts.dataUrl});background-repeat:no-repeat;background-size:${useContainAmbient ? "contain" : "cover"};background-position:${useContainAmbient ? "center center" : bgPos};opacity:${alpha.toFixed(3)};${blur > 0 ? `filter:blur(${blur}px);` : ""}${scaleCss}"></div>
        <div style="position:absolute;inset:0;background:${scrimCss};"></div>
    `;

    document.body.classList.add("has-bg");
}

export function removeSmartWallpaper() {
    document.getElementById("bg-wallpaper-host")?.remove();
    document.getElementById("bg-image-layer")?.remove();
    document.body.classList.remove("has-bg");
}
