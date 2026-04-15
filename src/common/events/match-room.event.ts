export class MatchRoomCreatedEvent {
  constructor(
    public readonly matchId: string,
    public readonly roomCode: string,
    public readonly player1Id: string,
    public readonly player2Id: string,
  ) {}
}

export class MatchRoomBothJoinedEvent {
  constructor(
    public readonly matchId: string,
    public readonly roomCode: string,
    public readonly player1Id: string,
    public readonly player2Id: string,
  ) {}
}

export class MatchRoomExpiredEvent {
  constructor(
    public readonly matchId: string,
    public readonly roomCode: string,
  ) {}
}

export class MatchRoomStartedEvent {
  constructor(
    public readonly matchId: string,
    public readonly roomCode: string,
  ) {}
}

export class MatchRoomEndedEvent {
  constructor(
    public readonly matchId: string,
    public readonly roomCode: string,
    public readonly matchRoomId: string,
  ) {}
}

export class MatchRiskAssessedEvent {
  constructor(
    public readonly matchRoomId: string,
    public readonly matchId: string,
    public readonly normalizedScore: number,
    public readonly action: string,
  ) {}
}

export class MatchVodNoResultEvent {
  constructor(
    public readonly matchRoomId: string,
    public readonly matchId: string,
  ) {}
}

export class MatchProofSubmittedEvent {
  constructor(
    public readonly matchRoomId: string,
    public readonly playerId: string,
    public readonly proofType: string,
  ) {}
}

export class MatchReviewDecisionEvent {
  constructor(
    public readonly matchRoomId: string,
    public readonly matchId: string,
    public readonly decision: string,
    public readonly reviewerId: string,
  ) {}
}
