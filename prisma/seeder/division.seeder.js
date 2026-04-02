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
exports.seedDivisions = seedDivisions;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const yaml = __importStar(require("js-yaml"));
async function seedDivisions(prisma) {
    console.log('🌱 Starting division seeder (divisions only; no leagues / LeagueSeason)...');
    const leaguesDir = path.join(__dirname, 'leagues');
    if (!fs.existsSync(leaguesDir)) {
        console.log(`⚠️  Leagues directory not found at ${leaguesDir}. Skipping...`);
        return;
    }
    const yamlFiles = fs
        .readdirSync(leaguesDir)
        .filter((file) => file.endsWith('.yaml') || file.endsWith('.yml'))
        .sort();
    if (yamlFiles.length === 0) {
        console.log('⚠️  No YAML files found in leagues directory. Skipping...');
        return;
    }
    let divisionsCreated = 0;
    for (const file of yamlFiles) {
        const filePath = path.join(leaguesDir, file);
        try {
            const divisionName = file
                .replace(/^\d+-/, '')
                .replace(/\.(yaml|yml)$/, '')
                .split('-')
                .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
                .join(' ');
            console.log(`\n📁 Processing ${file} -> Division: ${divisionName}`);
            const fileContent = fs.readFileSync(filePath, 'utf8');
            const data = yaml.load(fileContent);
            if (data?.leagues &&
                Array.isArray(data.leagues) &&
                data.leagues.length > 0) {
                console.log(`  ℹ️  YAML contains ${data.leagues.length} league entr(y/ies); ignored (create leagues through seasons/admin).`);
            }
            let division = await prisma.division.findUnique({
                where: { name: divisionName },
            });
            if (!division) {
                const orderMatch = file.match(/^(\d+)-/);
                const order = orderMatch ? parseInt(orderMatch[1], 10) : 999;
                division = await prisma.division.create({
                    data: {
                        name: divisionName,
                        description: `Competitive leagues for ${divisionName.toLowerCase()} tier players`,
                        order,
                    },
                });
                divisionsCreated++;
                console.log(`✅ Created division: ${divisionName}`);
            }
            else {
                console.log(`ℹ️  Division already exists: ${divisionName}`);
            }
        }
        catch (error) {
            console.error(`❌ Error processing ${file}:`, error);
            continue;
        }
    }
    console.log(`\n✅ Division seeding complete!`);
    console.log(`   Divisions created: ${divisionsCreated}`);
}
//# sourceMappingURL=division.seeder.js.map