import path from 'node:path';
import * as dotenv from 'dotenv';

/** Runs before `@prisma/client` import so `DATABASE_URL` matches backend `.env`. */
dotenv.config({
  path: path.resolve(__dirname, '../.env'),
  override: true,
});
