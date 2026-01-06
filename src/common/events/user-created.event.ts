import { User } from "@prisma/client/index-browser";


export class UserCreatedEvent {
  constructor(
    public readonly user: User,
  ) {}
}

