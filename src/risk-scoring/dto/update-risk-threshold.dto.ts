import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

const factorWeightsSchema = z.record(
  z.string(),
  z.number().finite().min(0).max(500),
);

export const updateRiskThresholdSchema = z
  .object({
    autoApproveMax: z.number().int().min(0).max(100),
    softFlagMax: z.number().int().min(0).max(100),
    hardFlagMax: z.number().int().min(0).max(100),
    autoConfirmDelayMs: z.number().int().min(60_000).max(604_800_000),
    factorWeights: factorWeightsSchema,
  })
  .refine((d) => d.autoApproveMax <= d.softFlagMax && d.softFlagMax <= d.hardFlagMax, {
    message:
      'Normalized score bands must satisfy autoApproveMax ≤ softFlagMax ≤ hardFlagMax',
    path: ['softFlagMax'],
  });

export class UpdateRiskThresholdDto extends createZodDto(updateRiskThresholdSchema) {}
