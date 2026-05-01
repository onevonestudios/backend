export interface ForfeitOutcome {
  kind: 'opponent_no_show' | 'mutual' | 'mutual_kickoff_deadline';
  winnerId?: string;
}

export class MatchResultConfirmedEvent {
  constructor(
    public readonly matchId: string,
    public readonly leagueId: string,
    public readonly seasonId: string,
    public readonly player1Id: string,
    public readonly player2Id: string,
    public readonly player1Score: number,
    public readonly player2Score: number,
    public readonly confirmedBy: string,
    public readonly autoConfirmedByOcr = false,
    public readonly forfeitOutcome?: ForfeitOutcome,
    /** Risk pipeline / delayed soft-flag auto-approve (not OCR or opponent confirm). */
    public readonly confirmedBySystem = false,
  ) {}
}

