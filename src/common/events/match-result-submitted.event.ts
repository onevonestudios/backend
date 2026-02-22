export class MatchResultSubmittedEvent {
  constructor(
    public readonly matchId: string,
    public readonly resultId: string,
    public readonly leagueId: string,
    public readonly player1Id: string,
    public readonly player2Id: string,
    public readonly player1Score: number,
    public readonly player2Score: number,
    public readonly submittedBy: string,
  ) {}
}

