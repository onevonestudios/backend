export class WithdrawalOtpRequestedEvent {
  constructor(
    public readonly email: string,
    public readonly otp: string,
  ) {}
}
