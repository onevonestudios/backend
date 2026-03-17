import * as bcrypt from 'bcrypt';

const OTP_SALT_ROUNDS = 10;

/**
 * Hash an OTP code before storing in the database.
 * Uses bcrypt for one-way hashing - plaintext cannot be recovered.
 */
export async function hashOtp(plaintext: string): Promise<string> {
  return bcrypt.hash(plaintext, OTP_SALT_ROUNDS);
}

/**
 * Verify a user-provided OTP against a stored hash.
 */
export async function verifyOtp(plaintext: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plaintext, hash);
}
