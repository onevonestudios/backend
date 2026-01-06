export class SkillVerificationSubmittedEvent {
  constructor(
    public readonly verificationId: string,
    public readonly userId: string,
    public readonly gameVersion: string,
  ) {}
}

