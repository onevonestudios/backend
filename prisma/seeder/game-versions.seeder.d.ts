import { PrismaClient } from '@prisma/client';
export declare const GAME_VERSIONS: readonly [{
    readonly code: "FC25";
    readonly name: "FC 25";
    readonly order: 0;
}, {
    readonly code: "FC26";
    readonly name: "FC 26";
    readonly order: 1;
}];
export declare function seedGameVersions(prisma: PrismaClient): Promise<void>;
