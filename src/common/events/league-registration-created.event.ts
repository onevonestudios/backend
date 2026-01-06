export class LeagueRegistrationCreatedEvent {
  constructor(
    public readonly registrationId: string,
    public readonly leagueId: string,
    public readonly userId: string,
  ) {}
}

