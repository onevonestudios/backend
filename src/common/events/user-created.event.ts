import { User } from "@prisma/client/index-browser";

export class UserCreatedEvent {
  constructor(
    public readonly user: User,
    /** Plaintext OTP for verification email (only available at creation; not stored in DB) */
    public readonly otp?: string,
  ) {}
}

