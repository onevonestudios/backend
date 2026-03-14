export class MatchDisputeResolvedEvent {
  constructor(
    public readonly disputeId: string,
    public readonly filedBy: string,
    public readonly status: 'RESOLVED' | 'DISMISSED',
    public readonly matchId: string,
    public readonly leagueId: string,
    public readonly finalResultStatus: 'CONFIRMED' | 'ADMIN_OVERRIDE',
    public readonly player1Score: number,
    public readonly player2Score: number,
  ) {}
}
