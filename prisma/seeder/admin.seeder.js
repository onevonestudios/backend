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
exports.seedAdmin = seedAdmin;
const client_1 = require("@prisma/client");
const bcrypt = __importStar(require("bcrypt"));
async function seedAdmin(prisma) {
    console.log('🌱 Starting admin account seeder...');
    const adminEmail = process.env.ADMIN_EMAIL || 'admin@onevonestudios.com';
    const adminPassword = process.env.ADMIN_PASSWORD || 'Admin123!@#';
    const adminFirstName = process.env.ADMIN_FIRST_NAME || 'Admin';
    const adminLastName = process.env.ADMIN_LAST_NAME || 'User';
    const adminDisplayName = process.env.ADMIN_DISPLAY_NAME || 'Administrator';
    const existingAdmin = await prisma.user.findUnique({
        where: { email: adminEmail },
    });
    if (existingAdmin) {
        console.log(`⚠️  Admin account with email ${adminEmail} already exists. Skipping...`);
        if (existingAdmin.role !== client_1.UserRole.SUPER_ADMIN) {
            await prisma.user.update({
                where: { id: existingAdmin.id },
                data: { role: client_1.UserRole.SUPER_ADMIN },
            });
            console.log(`✅ Updated existing user to SUPER_ADMIN role.`);
        }
        return;
    }
    const passwordHash = await bcrypt.hash(adminPassword, 12);
    const admin = await prisma.user.create({
        data: {
            email: adminEmail,
            password: passwordHash,
            firstName: adminFirstName,
            lastName: adminLastName,
            role: client_1.UserRole.SUPER_ADMIN,
            emailVerified: true,
            profile: {
                create: {
                    displayName: adminDisplayName,
                },
            },
        },
        include: {
            profile: true,
        },
    });
    console.log('✅ Admin account created successfully!');
    console.log(`   Email: ${admin.email}`);
    console.log(`   Role: ${admin.role}`);
    console.log(`   Display Name: ${admin.profile?.displayName}`);
    console.log(`   ID: ${admin.id}`);
    console.log('');
    console.log('⚠️  Please change the default password after first login!');
}
//# sourceMappingURL=admin.seeder.js.map