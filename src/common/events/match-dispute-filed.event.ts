export class MatchDisputeFiledEvent {
  constructor(
    public readonly disputeId: string,
    public readonly matchId: string,
    public readonly filedBy: string,
    public readonly reason: string,
  ) {}
}

