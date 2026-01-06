export class PromotionRelegationProcessedEvent {
  constructor(
    public readonly userId: string,
    public readonly email: string | null,
    public readonly type: 'promotion' | 'relegation',
    public readonly leagueName: string,
  ) {}
}

