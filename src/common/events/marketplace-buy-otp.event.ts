export class MarketplaceBuyOtpEvent {
  constructor(
    public readonly email: string,
    public readonly otpCode: string,
    public readonly listingId: string,
    public readonly cardLabel: string,
    public readonly priceCents: number,
  ) {}
}
