export class SkillVerificationReviewedEvent {
  constructor(
    public readonly verificationId: string,
    public readonly userId: string,
    public readonly email: string,
    public readonly status: 'approved' | 'rejected',
    public readonly adminNotes: string | null,
  ) {}
}

