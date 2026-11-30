import { PROFILE_THEME_MAX_BYTES, profileThemeSchema } from "@nethack/contracts";
import { ValidationError } from "../../../core/errors.js";

const DATA_URL_PATTERN = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const MAX_THEME_DIMENSION = 8192;
const MAX_THEME_PIXELS = 16_000_000;

interface ImageDimensions {
    readonly width: number;
    readonly height: number;
}

/**
 * Re-validates an uploaded theme on the server. The client-declared MIME type
 * must match the file signature, the decoded image must fit the 7 MB cap, and
 * the header-declared dimensions must be small enough to decode safely.
 * SVG is not accepted because it can carry script content.
 */
export function normalizeProfileTheme(input: string): string {
    const match = DATA_URL_PATTERN.exec(input);
    if (match === null) {
        throw new ValidationError(
            "Profile theme images must be PNG, JPEG, GIF, or WebP data URLs.",
        );
    }
    const mimeType = match[1] ?? "";
    const encoded = match[2] ?? "";
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length === 0) {
        throw new ValidationError("The profile theme image is empty.");
    }
    if (bytes.length > PROFILE_THEME_MAX_BYTES) {
        throw new ValidationError("Profile theme images must be 7 MB or smaller.");
    }
    if (!matchesSignature(mimeType, bytes)) {
        throw new ValidationError("The profile theme image data does not match its file type.");
    }
    assertSafeDimensions(readImageDimensions(mimeType, bytes));
    return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

/** Returns the stored theme only when it is a safe raster data URL. */
export function publicProfileTheme(theme: string | null): string | null {
    if (theme === null) {
        return null;
    }
    return profileThemeSchema.safeParse(theme).success ? theme : null;
}

function matchesSignature(mimeType: string, bytes: Buffer): boolean {
    switch (mimeType) {
        case "image/png":
            return (
                bytes.length >= 8 &&
                bytes[0] === 0x89 &&
                bytes[1] === 0x50 &&
                bytes[2] === 0x4e &&
                bytes[3] === 0x47 &&
                bytes[4] === 0x0d &&
                bytes[5] === 0x0a &&
                bytes[6] === 0x1a &&
                bytes[7] === 0x0a
            );
        case "image/jpeg":
            return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
        case "image/gif":
            return (
                bytes.length >= 6 &&
                (bytes.subarray(0, 6).toString("ascii") === "GIF87a" ||
                    bytes.subarray(0, 6).toString("ascii") === "GIF89a")
            );
        case "image/webp":
            return (
                bytes.length >= 12 &&
                bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
                bytes.subarray(8, 12).toString("ascii") === "WEBP"
            );
        default:
            return false;
    }
}

function assertSafeDimensions(dimensions: ImageDimensions | null): void {
    if (dimensions === null) {
        throw new ValidationError("The profile theme image header could not be read.");
    }
    const { width, height } = dimensions;
    if (width < 1 || height < 1 || width > MAX_THEME_DIMENSION || height > MAX_THEME_DIMENSION) {
        throw new ValidationError("Profile theme images must be at most 8192 pixels on each side.");
    }
    // Both sides are bounded by 8192 here, so the product is an exact integer.
    if (width * height > MAX_THEME_PIXELS) {
        throw new ValidationError("Profile theme images must be at most 16 megapixels.");
    }
}

function readImageDimensions(mimeType: string, bytes: Buffer): ImageDimensions | null {
    switch (mimeType) {
        case "image/png":
            return readPngDimensions(bytes);
        case "image/jpeg":
            return readJpegDimensions(bytes);
        case "image/gif":
            return readGifDimensions(bytes);
        case "image/webp":
            return readWebpDimensions(bytes);
        default:
            return null;
    }
}

function readPngDimensions(bytes: Buffer): ImageDimensions | null {
    // Signature (8) + chunk length (4) + "IHDR" (4) + width (4) + height (4).
    if (bytes.length < 24 || bytes.toString("ascii", 12, 16) !== "IHDR") {
        return null;
    }
    if (bytes.readUInt32BE(8) !== 13) {
        return null;
    }
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function readJpegDimensions(bytes: Buffer): ImageDimensions | null {
    let offset = 2;
    while (offset + 1 < bytes.length) {
        if (bytes[offset] !== 0xff) {
            return null;
        }
        let markerOffset = offset + 1;
        while (markerOffset < bytes.length && bytes[markerOffset] === 0xff) {
            markerOffset += 1;
        }
        if (markerOffset >= bytes.length) {
            return null;
        }
        const marker = bytes.readUInt8(markerOffset);
        offset = markerOffset + 1;
        // Standalone markers have no segment length.
        if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
            continue;
        }
        // A frame header must appear before the scan or the end of the image.
        if (marker === 0x00 || marker === 0xd9 || marker === 0xda) {
            return null;
        }
        if (offset + 2 > bytes.length) {
            return null;
        }
        const segmentLength = bytes.readUInt16BE(offset);
        if (segmentLength < 2 || offset + segmentLength > bytes.length) {
            return null;
        }
        if (isStartOfFrameMarker(marker)) {
            // Length (2) + precision (1) + height (2) + width (2).
            if (segmentLength < 7) {
                return null;
            }
            return {
                height: bytes.readUInt16BE(offset + 3),
                width: bytes.readUInt16BE(offset + 5),
            };
        }
        offset += segmentLength;
    }
    return null;
}

function isStartOfFrameMarker(marker: number): boolean {
    return (
        marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    );
}

function readGifDimensions(bytes: Buffer): ImageDimensions | null {
    // Signature (6) + logical screen width (2) + height (2).
    if (bytes.length < 13) {
        return null;
    }
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
}

function readWebpDimensions(bytes: Buffer): ImageDimensions | null {
    // RIFF header (12) + chunk fourcc (4) + chunk size (4).
    if (bytes.length < 20) {
        return null;
    }
    const format = bytes.toString("ascii", 12, 16);
    const chunkSize = bytes.readUInt32LE(16);
    if (chunkSize < 2 || 20 + chunkSize > bytes.length) {
        return null;
    }
    if (format === "VP8 ") {
        // Frame tag (3) + start code (3) + width (2) + height (2).
        if (
            chunkSize < 10 ||
            bytes.readUInt8(23) !== 0x9d ||
            bytes.readUInt8(24) !== 0x01 ||
            bytes.readUInt8(25) !== 0x2a
        ) {
            return null;
        }
        return {
            width: bytes.readUInt16LE(26) & 0x3fff,
            height: bytes.readUInt16LE(28) & 0x3fff,
        };
    }
    if (format === "VP8L") {
        // Signature (1) + width minus one and height minus one (4, little-endian).
        if (chunkSize < 5 || bytes.readUInt8(20) !== 0x2f) {
            return null;
        }
        const packed = bytes.readUInt32LE(21);
        return {
            width: (packed & 0x3fff) + 1,
            height: ((packed >>> 14) & 0x3fff) + 1,
        };
    }
    if (format === "VP8X") {
        // Flags (1) + reserved (3) + width minus one (3) + height minus one (3).
        if (chunkSize < 10) {
            return null;
        }
        return {
            width: bytes.readUIntLE(24, 3) + 1,
            height: bytes.readUIntLE(27, 3) + 1,
        };
    }
    return null;
}
