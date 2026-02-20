import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const bulkUserIdsSchema = z.object({
  userIds: z.array(z.string().cuid()).min(1, 'At least one user ID is required'),
});

export class BulkUserIdsDto extends createZodDto(bulkUserIdsSchema) {}
