# oneVone Backend API

Backend API for oneVone - FC 25/26 Competitive League Platform

## Tech Stack

- **Framework**: NestJS 11
- **Database**: PostgreSQL 15+ with Prisma ORM
- **Authentication**: JWT with refresh tokens
- **Validation**: Zod schemas
- **File Upload**: Multer + Sharp
- **Email**: NodeMailer
- **Documentation**: Swagger/OpenAPI
- **Containerization**: Docker & Docker Compose

## Prerequisites

- Node.js 20.x LTS
- pnpm (recommended) or npm
- Docker and Docker Compose
- PostgreSQL 15+ (or use Docker)

## Setup

1. **Clone the repository and install dependencies:**

```bash
pnpm install
```

2. **Set up environment variables:**

Copy `.env.example` to `.env` and fill in the required values:

```bash
cp .env.example .env
```

Required environment variables:
- `DATABASE_URL`: PostgreSQL connection string
- `JWT_SECRET`: Secret key for JWT tokens (min 32 characters)
- `JWT_REFRESH_SECRET`: Secret key for refresh tokens (min 32 characters)
- `EMAIL_HOST`, `EMAIL_USER`, `EMAIL_PASSWORD`: Email service credentials

3. **Start PostgreSQL with Docker:**

```bash
docker-compose up -d postgres
```

4. **Run database migrations:**

```bash
pnpm prisma migrate dev
```

5. **Generate Prisma Client:**

```bash
pnpm prisma generate
```

6. **Start the development server:**

```bash
pnpm start:dev
```

The API will be available at `http://localhost:3000`
Swagger documentation at `http://localhost:3000/api`

## Docker Setup

To run everything with Docker:

```bash
docker-compose up -d
```

This will start:
- PostgreSQL database
- Backend API server

## API Documentation

Once the server is running, visit `http://localhost:3000/api` for interactive Swagger documentation.

## Project Structure

```
src/
├── auth/                 # Authentication module
├── users/                # User management
├── skill-verification/   # Skill verification system
├── leagues/              # League management
├── matches/              # Match results and disputes
├── statistics/           # Standings and statistics
├── promotion-relegation/ # Promotion/relegation logic
├── common/               # Shared utilities
│   ├── decorators/       # Custom decorators
│   ├── filters/          # Exception filters
│   ├── guards/           # Auth guards
│   ├── pipes/            # Validation pipes
│   ├── file-upload/      # File upload service
│   └── email/            # Email service
├── config/               # Configuration module
└── database/             # Prisma service
```

## Key Features

### Authentication
- User registration with email verification
- JWT-based authentication with refresh tokens
- Password reset functionality
- Role-based access control (User, Admin, SuperAdmin)

### User Management
- User profiles
- Gaming platform linking (PSN, Xbox, EA ID, Steam)
- Skill verification system

### League Management
- Create and manage leagues
- League registration with eligibility checks
- Roster management (20 players per league)

### Match Management
- Match result submission
- Result confirmation workflow
- Dispute filing system
- Auto-confirmation after 24 hours

### Statistics
- Real-time league standings
- Player statistics
- Match history
- Head-to-head records

### Promotion & Relegation
- Automated season end processing
- Top 3 promotion, bottom 3 relegation
- Historical records

## Scripts

- `pnpm start:dev` - Start development server with hot reload
- `pnpm build` - Build for production
- `pnpm start:prod` - Start production server
- `pnpm prisma:migrate` - Run database migrations
- `pnpm prisma:seed` - Run default seed (admin, divisions, seasons from YAML if present)
- `pnpm prisma:seed:full` - Run full season seeder (game versions, divisions, one season, all tiers/leagues, users, fixtures, results, standings)
- `pnpm prisma:studio` - Open Prisma Studio
- `pnpm test` - Run tests
- `pnpm test:e2e` - Run backend e2e/feature tests
- `pnpm test:e2e:ci` - Run e2e/feature tests using `.env.test`
- `pnpm db:test:setup` - Create test DB and run migrations (run once before first e2e run)
- `pnpm db:test:reset` - Drop, recreate, and migrate test DB (use if schema is stuck)
- `pnpm lint` - Run linter

## Environment Variables
See `.env.example` for all available environment variables.

For e2e tests:
- Create `backend/.env.test` (recommended) based on `backend/.env.test.example`
- Set `DATABASE_URL` in `.env.test` to a dedicated test database (e.g. `onevone_test`)
- Run `npm run db:test:setup` once to create the test DB and apply migrations
- The test runner will fall back to `backend/.env` if `.env.test` does not exist

## License

UNLICENSED
