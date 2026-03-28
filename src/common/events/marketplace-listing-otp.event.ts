export class MarketplaceListingOtpEvent {
  constructor(
    public readonly email: string,
    public readonly otpCode: string,
    public readonly cardLabel: string,
    public readonly priceCents: number,
  ) {}
}
