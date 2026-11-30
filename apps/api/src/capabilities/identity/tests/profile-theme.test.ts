import { describe, expect, it } from "vitest";
import { PROFILE_THEME_MAX_BYTES } from "@nethack/contracts";
import { ValidationError } from "../../../core/errors.js";
import { normalizeProfileTheme, publicProfileTheme } from "../domain/profile-theme.js";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBP_SIGNATURE = Buffer.concat([
    Buffer.from("RIFF", "ascii"),
    Buffer.from([0x20, 0x00, 0x00, 0x00]),
    Buffer.from("WEBP", "ascii"),
]);
const GIF_SIGNATURE = Buffer.from("GIF89a", "ascii");

function dataUrl(mimeType: string, bytes: Buffer): string {
    return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

function pngBytes(width: number, height: number): Buffer {
    const bytes = Buffer.alloc(24);
    PNG_SIGNATURE.copy(bytes);
    bytes.writeUInt32BE(13, 8);
    bytes.write("IHDR", 12, "ascii");
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
    return bytes;
}

function gifBytes(width: number, height: number): Buffer {
    const bytes = Buffer.alloc(13);
    bytes.write("GIF89a", 0, "ascii");
    bytes.writeUInt16LE(width, 6);
    bytes.writeUInt16LE(height, 8);
    return bytes;
}

function jpegBytes(width: number, height: number): Buffer {
    const bytes = Buffer.alloc(15);
    bytes.set([0xff, 0xd8, 0xff, 0xc0], 0);
    bytes.writeUInt16BE(11, 4);
    bytes.writeUInt8(8, 6);
    bytes.writeUInt16BE(height, 7);
    bytes.writeUInt16BE(width, 9);
    bytes.writeUInt8(1, 11);
    bytes.writeUInt8(1, 12);
    bytes.writeUInt8(0x11, 13);
    return bytes;
}

function riffChunk(fourcc: string, payload: Buffer): Buffer {
    const header = Buffer.alloc(20);
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(payload.length + 12, 4);
    header.write("WEBP", 8, "ascii");
    header.write(fourcc, 12, "ascii");
    header.writeUInt32LE(payload.length, 16);
    return Buffer.concat([header, payload]);
}

function webpLossyBytes(width: number, height: number): Buffer {
    const payload = Buffer.alloc(10);
    payload.set([0x9d, 0x01, 0x2a], 3);
    payload.writeUInt16LE(width, 6);
    payload.writeUInt16LE(height, 8);
    return riffChunk("VP8 ", payload);
}

function webpLosslessBytes(width: number, height: number): Buffer {
    const payload = Buffer.alloc(5);
    payload.writeUInt8(0x2f, 0);
    payload.writeUInt32LE((width - 1) | ((height - 1) << 14), 1);
    return riffChunk("VP8L", payload);
}

function webpExtendedBytes(width: number, height: number): Buffer {
    const payload = Buffer.alloc(10);
    payload.writeUIntLE(width - 1, 4, 3);
    payload.writeUIntLE(height - 1, 7, 3);
    return riffChunk("VP8X", payload);
}

describe("profile theme validation", () => {
    it("accepts PNG, JPEG, GIF, and WebP images", () => {
        const png = pngBytes(32, 24);
        const jpeg = jpegBytes(32, 24);
        const gif = gifBytes(32, 24);
        const webp = webpLossyBytes(32, 24);
        expect(normalizeProfileTheme(dataUrl("image/png", png))).toBe(dataUrl("image/png", png));
        expect(normalizeProfileTheme(dataUrl("image/jpeg", jpeg))).toBe(
            dataUrl("image/jpeg", jpeg),
        );
        expect(normalizeProfileTheme(dataUrl("image/gif", gif))).toBe(dataUrl("image/gif", gif));
        expect(normalizeProfileTheme(dataUrl("image/webp", webp))).toBe(
            dataUrl("image/webp", webp),
        );
    });

    it("accepts lossless and extended WebP headers", () => {
        const lossless = webpLosslessBytes(1200, 800);
        const extended = webpExtendedBytes(1200, 800);
        expect(normalizeProfileTheme(dataUrl("image/webp", lossless))).toBe(
            dataUrl("image/webp", lossless),
        );
        expect(normalizeProfileTheme(dataUrl("image/webp", extended))).toBe(
            dataUrl("image/webp", extended),
        );
    });

    it("accepts dimensions at the per-side limit", () => {
        const png = pngBytes(8192, 120);
        expect(normalizeProfileTheme(dataUrl("image/png", png))).toBe(dataUrl("image/png", png));
    });

    it("rejects oversized dimensions", () => {
        const cases: readonly [string, Buffer][] = [
            ["image/png", pngBytes(8193, 1)],
            ["image/png", pngBytes(1, 8193)],
            ["image/png", pngBytes(5000, 4000)],
            ["image/gif", gifBytes(10000, 1)],
            ["image/jpeg", jpegBytes(9000, 1)],
            ["image/webp", webpLossyBytes(16383, 1)],
            ["image/webp", webpLosslessBytes(16384, 1)],
            ["image/webp", webpExtendedBytes(8193, 1)],
        ];
        for (const [mimeType, bytes] of cases) {
            expect(() => normalizeProfileTheme(dataUrl(mimeType, bytes))).toThrow(ValidationError);
        }
    });

    it("rejects pixel counts over the total limit", () => {
        expect(() => normalizeProfileTheme(dataUrl("image/png", pngBytes(8192, 8192)))).toThrow(
            ValidationError,
        );
        expect(() =>
            normalizeProfileTheme(dataUrl("image/webp", webpExtendedBytes(4000, 4001))),
        ).toThrow(ValidationError);
    });

    it("rejects headers whose dimensions cannot be parsed", () => {
        const truncatedPng = pngBytes(32, 24).subarray(0, 20);
        const badIhdrLength = pngBytes(32, 24);
        badIhdrLength.writeUInt32BE(12, 8);
        const zeroWidthPng = pngBytes(0, 24);
        const truncatedGif = GIF_SIGNATURE;
        const truncatedJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08]);
        const badJpegMarker = Buffer.from([0xff, 0xd8, 0x00, 0x00]);
        const badVp8StartCode = webpLossyBytes(32, 24);
        badVp8StartCode.writeUInt8(0x00, 23);
        const badVp8lSignature = webpLosslessBytes(32, 24);
        badVp8lSignature.writeUInt8(0x00, 20);
        const unknownFourcc = riffChunk("ANIM", Buffer.alloc(6));
        const oversizedChunk = webpLossyBytes(32, 24);
        oversizedChunk.writeUInt32LE(1000, 16);
        const cases: readonly [string, Buffer][] = [
            ["image/png", truncatedPng],
            ["image/png", badIhdrLength],
            ["image/png", zeroWidthPng],
            ["image/gif", truncatedGif],
            ["image/jpeg", truncatedJpeg],
            ["image/jpeg", badJpegMarker],
            ["image/webp", badVp8StartCode],
            ["image/webp", badVp8lSignature],
            ["image/webp", unknownFourcc],
            ["image/webp", oversizedChunk],
        ];
        for (const [mimeType, bytes] of cases) {
            expect(() => normalizeProfileTheme(dataUrl(mimeType, bytes))).toThrow(ValidationError);
        }
    });

    it("rejects SVG data URLs", () => {
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        expect(() => normalizeProfileTheme(dataUrl("image/svg+xml", svg))).toThrow(ValidationError);
        expect(() => normalizeProfileTheme(dataUrl("image/png", svg))).toThrow(ValidationError);
    });

    it("rejects a file whose data does not match its declared type", () => {
        expect(() => normalizeProfileTheme(dataUrl("image/jpeg", PNG_SIGNATURE))).toThrow(
            ValidationError,
        );
        expect(() => normalizeProfileTheme(dataUrl("image/png", WEBP_SIGNATURE))).toThrow(
            ValidationError,
        );
    });

    it("rejects images over the 7 MB limit", () => {
        const oversized = Buffer.alloc(PROFILE_THEME_MAX_BYTES + 1);
        pngBytes(32, 24).copy(oversized);
        expect(() => normalizeProfileTheme(dataUrl("image/png", oversized))).toThrow(
            ValidationError,
        );
    });

    it("rejects malformed and empty payloads", () => {
        expect(() => normalizeProfileTheme("https://example.com/theme.png")).toThrow(
            ValidationError,
        );
        expect(() => normalizeProfileTheme("data:image/png;base64,")).toThrow(ValidationError);
        expect(() => normalizeProfileTheme("data:image/png;base64,!!!")).toThrow(ValidationError);
    });
});

describe("public profile theme", () => {
    it("returns a stored safe data URL", () => {
        expect(publicProfileTheme(dataUrl("image/png", PNG_SIGNATURE))).toBe(
            dataUrl("image/png", PNG_SIGNATURE),
        );
    });

    it("drops values that are not safe raster data URLs", () => {
        expect(publicProfileTheme(null)).toBeNull();
        expect(publicProfileTheme("https://example.com/theme.png")).toBeNull();
        expect(publicProfileTheme("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBeNull();
    });
});
