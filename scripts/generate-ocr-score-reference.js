"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const path = __importStar(require("path"));
const REFERENCE_WIDTH = 1920;
const REFERENCE_HEIGHT = 1080;
const REGIONS = [
    { name: 'Top-center (fulltime_2)', left: 800, top: 115, width: 320, height: 90, r: 0, g: 255, b: 100 },
    { name: 'Bottom-center (fulltime_1)', left: 700, top: 880, width: 520, height: 200, r: 100, g: 180, b: 255 },
    { name: 'Top-right (in-game HUD)', left: 900, top: 50, width: 120, height: 60, r: 255, g: 180, b: 0 },
];
async function main() {
    const sharp = (await Promise.resolve().then(() => __importStar(require('sharp')))).default;
    const base = sharp({
        create: {
            width: REFERENCE_WIDTH,
            height: REFERENCE_HEIGHT,
            channels: 3,
            background: { r: 40, g: 40, b: 45 },
        },
    });
    const composites = [];
    for (const reg of REGIONS) {
        const box = await sharp({
            create: {
                width: reg.width,
                height: reg.height,
                channels: 4,
                background: { r: reg.r, g: reg.g, b: reg.b, alpha: 0.75 },
            },
        })
            .png()
            .toBuffer();
        composites.push({ input: box, left: reg.left, top: reg.top });
    }
    const outPath = path.join(process.cwd(), 'ocr-score-reference.png');
    await base.composite(composites).png().toFile(outPath);
    console.log(`Reference image written to ${outPath}`);
    console.log('Regions (tried in order by OCR):');
    REGIONS.forEach((r, i) => {
        console.log(`  ${i + 1}. ${r.name}: left=${r.left}, top=${r.top}, ${r.width}×${r.height}`);
    });
    console.log('Ensure your EA FC score appears in one of these areas at 1920×1080.');
}
main().catch((err) => {
    console.error(err);
    process.exit(1);
});
//# sourceMappingURL=generate-ocr-score-reference.js.map