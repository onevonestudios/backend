# Product Requirements Document (PRD)

## TouchlineHQ - FC 25/26 Competitive League Platform

**Version:** 1.0  
**Date:** December 18, 2025  
**Document Owner:** TouchlineHQ Product Team  
**Author:** Chidi Nkwocha  
**Status:** Draft  

## Table of Contents

1. Executive Summary  
2. Product Vision & Goals  
3. User Personas  
4. Feature Requirements  
5. Technical Requirements  
6. User Flows  
7. Success Metrics  
8. Risk Assessment  
9. Development Roadmap  
10. Open Questions  
11. Appendix  

## 1. Executive Summary

### 1.1 Product Overview

TouchlineHQ is a web-based platform designed specifically for EA SPORTS FC 25 and FC 26 players across PC, PS5, and Xbox. It facilitates structured, long-term league play with promotion and relegation systems, skill-based player placement, automated fixtures and standings, live match streaming integration, and community engagement features. The platform aims to provide a credible, scalable alternative to casual friend leagues or generic tournament platforms by creating an esports-style ecosystem tailored to FC gameplay.

### 1.2 Problem Statement

Current FC 25/26 competitive players face several challenges:  
- Fragmented league management across Discord servers and spreadsheets.  
- No centralized platform for skill-based league placement and verification.  
- Difficulty discovering and watching live competitive matches.  
- Manual tracking of standings, statistics, and promotion/relegation.  
- Lack of transparency in competitive progression.  
- Generic platforms not tailored to FC gameplay and rules.  
- Short-term focus (tournaments instead of seasonal leagues).  
- Weak promotion/relegation systems and community engagement.  
- No unified platform supporting both FC 25 and FC 26 players across platforms.  

FC players seeking serious, recurring competition currently lack a purpose-built platform.

### 1.3 Solution & Monetization Overview

TouchlineHQ addresses these gaps with a comprehensive platform featuring automated league management, skill verification, streaming integration, and community tools. Monetization is integrated through a hybrid model including freemium subscriptions, paid leagues, advertising, sponsorships, and community-driven revenue streams, ensuring sustainability while prioritizing user experience. 

Projected first-year revenue: $50,000 – $150,000, scaling with user growth.

## 2. Product Vision & Goals

### 2.1 Vision Statement

To become the premier competitive platform for FC 25 and FC 26 players, providing a professional, transparent, and engaging environment for organized league play across all skill levels and gaming platforms (PC, PS5, Xbox).

### 2.2 Product Goals

1. **Primary Goal:** Launch MVP with support for 80 players (4 leagues × 20 players) by Q2 2026.  
2. **Secondary Goal:** Achieve 500+ registered players within 6 months of launch.  
3. **Tertiary Goal:** Integrate live streaming features with 50+ weekly streamed matches.  

### 2.3 Success Criteria

- 80% player retention rate across seasons.  
- 90% match completion rate (matches played as scheduled).  
- Average user session duration > 15 minutes.  
- 70% of players engage with streaming features.  
- Net Promoter Score (NPS) > 50.  

## 3. User Personas

### 3.1 Primary Persona: Competitive Player "Alex"

**Demographics:**  
- Age: 18-35.  
- Gaming platform: PC, PS5, or Xbox.  
- FC 25/26 skill level: Division Rivals Rank 3-7.  
- Location: Global (English-speaking regions).  

**Goals:**  
- Compete in organized leagues matching their skill level.  
- Track performance and improvement over time.  
- Connect with players of similar skill.  
- Potentially stream matches and build an audience.  

**Pain Points:**  
- Difficulty finding consistent competitive matches.  
- Unclear progression path in skill development.  
- Scattered league information across platforms.  
- Manual result reporting and disputes.  

**Behavior:**  
- Plays FC 25 or FC 26 3-5 times per week.  
- Active in gaming communities (Discord, Reddit).  
- Follows FC esports content.  
- May stream casually on Twitch/YouTube.  

### 3.2 Secondary Persona: League Administrator "Jordan"

**Demographics:**  
- Age: 25-40.  
- Experience: Has run community leagues before.  
- Technical comfort: Moderate to high.  

**Goals:**  
- Efficiently manage league operations.  
- Minimize disputes and manual work.  
- Grow league community.  
- Ensure fair competition.  

**Pain Points:**  
- Time-consuming manual standings updates.  
- Handling player disputes.  
- Managing promotion/relegation manually.  
- Tracking player eligibility.  

### 3.3 Tertiary Persona: Spectator/Fan "Casey"

**Demographics:**  
- Age: 16-30.  
- Plays FC 25/26 casually.  
- Enjoys watching competitive gaming.  

**Goals:**  
- Discover high-quality competitive FC matches.  
- Follow favorite players.  
- Engage with community.  
- Learn from competitive play.  

**Pain Points:**  
- Hard to find live competitive FC matches.  
- Don't know when matches are scheduled.  
- Limited interaction during matches.  

## 4. Feature Requirements

Features are phased by priority: MVP (Phase 1: Must Have), Enhanced (Phase 2: Should Have), Streaming (Phase 3: Could Have), and Community (Phase 4: Nice to Have).

### 4.1 Phase 1: MVP (Must Have)

#### 4.1.1 User Management

**Priority:** P0 (Critical)  

**Features:**  
- User registration and authentication.  
- Profile creation with gaming platform linking (PSN ID, Xbox Gamertag, EA ID, Steam ID/Origin ID for PC).  
- Password reset and account recovery.  
- Email verification.  
- Basic profile editing.  

**Acceptance Criteria:**  
- Users can register with email and password.  
- Users can link at least one gaming platform account (PC/PS5/Xbox).  
- Email verification is required before full access.  
- Password must meet security requirements (8+ characters, mix of letters/numbers).  
- Users can update profile information.  

#### 4.1.2 Skill Verification System

**Priority:** P0 (Critical)  

**Features:**  
- Upload screenshot of FC 25/26 Division Rivals rank or FUT Champions rating.  
- Admin review queue for verification.  
- Approved/Rejected status with feedback.  
- Skill tier assignment based on verification.  
- Game version selection (FC 25 or FC 26).  

**Acceptance Criteria:**  
- Users can upload image files (PNG, JPG, max 5MB).  
- Admins receive notifications of pending verifications.  
- Verification status is clearly displayed on user profile.  
- Users are notified of verification decisions.  
- Skill tiers: Elite (Div 1-2), Advanced (Div 3-5), Intermediate (Div 6-8), Beginner (Div 9-10).  

#### 4.1.3 League Management

**Priority:** P0 (Critical)  

**Features:**  
- Create and configure leagues (name, tier, season dates, game version, platform).  
- League registration system with eligibility checks.  
- Player roster management (20 players per league).  
- Automated standing calculations.  
- Match scheduling interface.  
- Platform and game version filtering.  

**Acceptance Criteria:**  
- Admins can create leagues with configurable parameters (including game version: FC 25/FC 26 and platform: PC/PS5/Xbox).  
- Players can browse and register for eligible leagues matching their platform and game version.  
- System prevents registration if skill tier, platform, or game version doesn't match.  
- League roster shows all 20 players with status.  
- Standings update automatically based on match results.  
- Match schedule displays upcoming fixtures.  

#### 4.1.4 Match Result Submission

**Priority:** P0 (Critical)  

**Features:**  
- Match result entry form (score, date, screenshots).  
- Result confirmation by opponent.  
- Screenshot upload for verification.  
- Dispute filing system.  
- Admin override capability.  

**Acceptance Criteria:**  
- Either player can submit match result.  
- Opponent receives notification to confirm result.  
- Results are pending until confirmed or admin-approved.  
- Users can upload match result screenshots.  
- Disputed results go to admin review queue.  
- Confirmed results update standings within 1 minute.  

#### 4.1.5 League Standings & Statistics

**Priority:** P0 (Critical)  

**Features:**  
- Real-time league standings table.  
- Points calculation (3 for win, 1 for draw, 0 for loss).  
- Goal difference and goals scored tracking.  
- Player match history.  
- Season statistics.  

**Acceptance Criteria:**  
- Standings display: Position, Player Name, Matches Played, Wins, Draws, Losses, GF, GA, GD, Points.  
- Standings sort by: Points (primary), Goal Difference (secondary), Goals Scored (tertiary).  
- Promotion zone (top 3) and relegation zone (bottom 3) clearly marked.  
- Player can view their complete match history.  
- Season statistics: Total matches, goals, win rate.  

#### 4.1.6 Promotion & Relegation System

**Priority:** P1 (High)  

**Features:**  
- Automated promotion/relegation at season end.  
- Season transition workflow.  
- Player notifications of promotion/relegation.  
- Historical season records.  

**Acceptance Criteria:**  
- Top 3 players automatically promoted to higher tier league.  
- Bottom 3 players automatically relegated to lower tier league.  
- Players receive email and in-app notification of status change.  
- System prevents promotion from highest tier and relegation from lowest tier.  
- Previous season standings are archived and viewable.  

### 4.2 Phase 2: Enhanced Features (Should Have)

#### 4.2.1 Multi-League Support

**Priority:** P1 (High)  

**Features:**  
- Support for multiple concurrent leagues per tier.  
- Cross-league leaderboards.  
- League comparison tools.  

**Acceptance Criteria:**  
- Platform supports minimum 4 leagues simultaneously (80 players).  
- Each tier can have multiple parallel leagues.  
- Global leaderboard aggregates performance across all leagues.  
- Players can view standings of other leagues in their tier.  

#### 4.2.2 Advanced Scheduling

**Priority:** P1 (High)  

**Features:**  
- Calendar integration.  
- Match reminders (email/push notifications).  
- Rescheduling requests.  
- Availability management.  

**Acceptance Criteria:**  
- Players can export schedule to Google Calendar/iCal.  
- Users receive notifications 24 hours and 1 hour before matches.  
- Players can request rescheduling with opponent approval.  
- Players can set availability preferences for match scheduling.  

#### 4.2.3 Enhanced Statistics Dashboard

**Priority:** P2 (Medium)  

**Features:**  
- Player performance trends over time.  
- Head-to-head records.  
- Advanced analytics (win rate by opponent tier, scoring patterns).  
- Comparative statistics.  

**Acceptance Criteria:**  
- Dashboard displays performance graphs over multiple seasons.  
- Users can view detailed head-to-head history with any opponent.  
- Analytics include: average goals per game, clean sheets, comeback wins.  
- Users can compare their stats with league/platform averages.  

#### 4.2.4 Communication System

**Priority:** P2 (Medium)  

**Features:**  
- In-platform messaging between players.  
- League announcements.  
- Match discussion threads.  
- Notification preferences.  

**Acceptance Criteria:**  
- Players can send direct messages to opponents.  
- League admins can post announcements visible to all league members.  
- Each match has a dedicated discussion thread.  
- Users can configure notification preferences (email, push, in-app).  

### 4.3 Phase 3: Streaming Integration (Could Have)

#### 4.3.1 Stream Profile Linking

**Priority:** P2 (Medium)  

**Features:**  
- Link Twitch/YouTube accounts to player profile.  
- Stream status indicator (live/offline).  
- Stream verification.  

**Acceptance Criteria:**  
- Users can link Twitch and YouTube channels via OAuth.  
- Profile shows "LIVE" badge when user is streaming.  
- Only verified streamers can display streaming status.  
- Stream link displays on player profile and match pages.  

#### 4.3.2 Live Match Hub

**Priority:** P2 (Medium)  

**Features:**  
- Discover live matches currently being streamed.  
- Embedded stream viewer.  
- Match context (league, standings, importance).  
- Upcoming streamed matches calendar.  

**Acceptance Criteria:**  
- Homepage displays all currently live streamed matches.  
- Users can watch streams without leaving platform.  
- Stream page shows: current score, league context, standings impact.  
- Calendar shows matches scheduled to be streamed in next 7 days.  

#### 4.3.3 VOD Archive

**Priority:** P3 (Low)  

**Features:**  
- Automatic VOD collection from linked streams.  
- Match replay library.  
- Highlight clips.  
- Search and filter functionality.  

**Acceptance Criteria:**  
- System automatically archives VODs from completed matches.  
- Users can search VODs by player, league, or date.  
- Each match page links to available VODs.  
- Users can create and share timestamped highlights.  

### 4.4 Phase 4: Community Features (Nice to Have)

#### 4.4.1 Forums & Discussion

**Priority:** P3 (Low)  

**Features:**  
- League-specific discussion boards.  
- General FC 26 strategy forums.  
- Player reputation system.  

#### 4.4.2 Tournaments

**Priority:** P3 (Low)  

**Features:**  
- Single/double elimination tournaments.  
- Cup competitions alongside league play.  
- Special event tournaments.  

#### 4.4.3 Mobile Applications

**Priority:** P3 (Low)  

**Features:**  
- iOS and Android native apps.  
- Push notifications for matches.  
- Mobile-optimized result submission.  

## 5. Technical Requirements

### 5.1 Architecture Overview

**Architecture Type:** Three-tier architecture with RESTful API.  

**Components:**  
- Frontend: Single-page application (SPA).  
- Backend: RESTful API server.  
- Database: Relational database (PostgreSQL).  
- File Storage: Cloud object storage for images.  
- Authentication: JWT-based authentication.  
- Real-time: WebSockets.  

### 5.2 Technology Stack

#### 5.2.1 Frontend

- Framework: React 18+ with Next.js 14+.  
- Styling: Tailwind CSS 3.x.  
- State Management: React Context API + React Query.  
- Form Handling: React Hook Form.  
- UI Components: shadcn/ui component library.  
- HTTP Client: Axios.  
- Routing: Next.js App Router.  
- Mobile (optional): React Native.  

**Justification:** Next.js provides excellent SEO and performance; Tailwind enables rapid UI development; React Query handles caching efficiently.

#### 5.2.2 Backend

- Runtime: Node.js 20.x LTS.  
- Framework: Express.js 4.x.  
- Language: TypeScript 5.x.  
- Authentication: Passport.js with JWT strategy.  
- Validation: Joi or Zod.  
- File Upload: Multer.  
- Image Processing: Sharp.  
- Email: NodeMailer with SendGrid/AWS SES.  

Alternative: Python with Django/FastAPI.  

**Justification:** TypeScript ensures type safety; Express is mature with a strong ecosystem; Node.js allows code sharing with frontend.

#### 5.2.3 Database

- Primary Database: PostgreSQL 15+.  
- ORM: Prisma or TypeORM.  
- Caching: Redis (for sessions and frequent data).  

**Schema Highlights:**  
- Users, Profiles, GamingPlatformLinks.  
- Leagues, Seasons, LeagueRegistrations.  
- Matches, MatchResults, MatchDisputes.  
- Statistics, Rankings, PromotionHistory.  

#### 5.2.4 Infrastructure & DevOps

- Hosting:  
  - Frontend: Vercel or Netlify.  
  - Backend: Railway, Render, or AWS ECS.  
  - Database: Managed PostgreSQL (Railway, Render, or AWS RDS).  
  - File Storage: AWS S3 or Cloudflare R2.  
- CI/CD: GitHub Actions.  
- Monitoring: Sentry (error tracking), LogRocket (session replay).  
- Analytics: Mixpanel or Amplitude.  
- Email Service: SendGrid or AWS SES.  

#### 5.2.5 Integrations

- Twitch API.  
- YouTube API.  
- Notification services (email/push).  
- Future: EA API (if supported for automated results).  

### 5.3 Security Requirements

#### 5.3.1 Authentication & Authorization

- JWT tokens with 1-hour expiration, refresh tokens with 7-day expiration.  
- Passwords hashed with bcrypt (cost factor: 12).  
- Role-based access control (User, Admin, Super Admin).  
- Rate limiting on authentication endpoints (5 attempts per 15 minutes).  

#### 5.3.2 Data Protection

- All API communication over HTTPS/TLS 1.3.  
- Input validation on all endpoints using Joi/Zod schemas.  
- SQL injection prevention via parameterized queries (ORM handles this).  
- XSS prevention via Content Security Policy headers.  
- CSRF protection via SameSite cookies.  

#### 5.3.3 File Upload Security

- File type validation (only PNG, JPG, JPEG allowed).  
- File size limits (5MB for verification screenshots).  
- Malware scanning for uploaded files.  
- Unique filename generation to prevent overwrites.  
- Separate storage bucket with restricted public access.  

#### 5.3.4 Privacy & Compliance

- GDPR-compliant data handling.  
- User data deletion on request.  
- Privacy policy and terms of service.  
- Cookie consent management.  
- Email opt-in/opt-out for notifications.  

### 5.4 Performance Requirements

#### 5.4.1 Response Time

- API endpoints: < 200ms for 95th percentile.  
- Page load time: < 2 seconds (First Contentful Paint).  
- Time to Interactive: < 3.5 seconds.  

#### 5.4.2 Scalability

- Support 1,000 concurrent users.  
- Handle 500 registered leagues.  
- Process 10,000+ matches per season.  
- Database queries optimized with indexes.  
- Horizontal scaling for peak match days.  

#### 5.4.3 Availability

- 99.5% uptime SLA.  
- Automated database backups (daily).  
- Disaster recovery plan with 24-hour RTO.  

### 5.5 Browser & Device Support

**Desktop Browsers:**  
- Chrome 100+.  
- Firefox 100+.  
- Safari 15+.  
- Edge 100+.  

**Mobile Browsers:**  
- iOS Safari 15+.  
- Chrome Mobile 100+.  
- Samsung Internet 18+.  

**Responsive Breakpoints:**  
- Mobile: 320px - 767px.  
- Tablet: 768px - 1023px.  
- Desktop: 1024px+.  

## 6. User Flows

### 6.1 New User Registration & League Entry

1. User lands on homepage → Clicks "Sign Up".  
2. Registration form: Enters email, password, display name; Agrees to terms; Submits.  
3. Email verification: Receives email; Clicks link; Email confirmed.  
4. Profile setup: Links gaming platform accounts; Optionally links Twitch/YouTube; Saves.  
5. Skill verification: Uploads screenshot; Submits for review; Status: pending.  
6. Browse leagues: Views eligible leagues; Reads details; Registers.  
7. League registration: Confirms; Receives email; Added to roster.  
8. Season begins: Views schedule; Receives reminders; Plays and submits results.  

### 6.2 Match Result Submission Flow

1. Match played (outside platform).  
2. Player A submits: Navigates to match page; Enters scores; Uploads screenshots; Submits.  
3. Player B notified: Views details; Decides:  
   - Confirm: Result finalized; Standings update.  
   - Dispute: Enters reason; Uploads evidence; Admin notified.  
   - No action (24 hours): Auto-confirms.  

### 6.3 Admin Verification Flow

1. User submits screenshot.  
2. Admin notified; Views dashboard.  
3. Reviews: Views profile/screenshot; Decides:  
   - Approve: Assigns tier; User notified; Access granted.  
   - Reject: Enters reason; User notified; Can resubmit.  

### 6.4 Season End & Promotion/Relegation Flow

1. Final match completed; League status: completed.  
2. Calculates standings; Assigns positions.  
3. Processes promotion/relegation: Top 3 promoted, bottom 3 relegated.  
4. Sends notifications.  
5. Admin creates new season; Players placed in new tiers.  
6. Players confirm participation; New season begins.  

## 7. Success Metrics

### 7.1 User Acquisition Metrics

- New user registrations: Target 100 in Month 1, 500 by Month 6.  
- Registration completion rate: > 70%.  
- Email verification rate: > 85%.  
- Skill verification approval rate: > 90%.  

### 7.2 Engagement Metrics

- Daily Active Users (DAU): Target 30% of registered users.  
- Weekly Active Users (WAU): Target 60% of registered users.  
- Average session duration: > 15 minutes.  
- Pages per session: > 5.  
- Return user rate: > 60% within 7 days.  

### 7.3 League Performance Metrics

- League fill rate: > 90% (18+ players).  
- Match completion rate: > 90%.  
- Result submission time: < 24 hours average.  
- Dispute rate: < 5%.  
- Season completion rate: > 85%.  

### 7.4 Platform Health Metrics

- API uptime: > 99.5%.  
- Average API response time: < 200ms (95th percentile).  
- Error rate: < 1%.  
- Page load time: < 2 seconds.  

### 7.5 Streaming Metrics (Phase 3)

- Stream link rate: > 30%.  
- Active streamers: > 15%.  
- Avg viewers per stream: > 10.  
- VOD view rate: > 40%.  

### 7.6 Retention Metrics

- 1-week retention: > 70%.  
- 1-month retention: > 50%.  
- Season-to-season retention: > 60%.  
- Churn rate: < 10% per month.  

### 7.7 Quality Metrics

- Net Promoter Score (NPS): > 50.  
- Customer Satisfaction (CSAT): > 4.0/5.0.  
- User-reported bugs per release: < 5 critical/high severity.  
- Average admin response time to disputes: < 24 hours.  

## 8. Risk Assessment

| Risk | Severity | Likelihood | Impact | Mitigation |
|------|----------|------------|--------|------------|
| EA API limitations | High | Medium | Limited automated validation | Manual + proof-based validation; Community moderation. |
| Cheating | High | Medium | Undermines fair play | Community moderation + reporting; Reputation system; Screenshot metadata verification. |
| Low early adoption | High | Medium | Insufficient players | Seed leagues + invite-only beta; Partner with content creators; Incentives for early adopters. |
| Scalability issues | Medium | Medium | Slow performance | Horizontal scaling; Caching (Redis); CDN; Load testing. |
| Data loss | High | Low | Loss of records | Daily backups; Point-in-time recovery; Replication. |
| Security breach | High | Low | Data exposure | Audits; Penetration testing; OWASP guidelines; Rate limiting. |
| Player retention issues | Medium | Medium | High churn | Clear onboarding; Engagement notifications; Rewards. |
| Admin burden too high | Medium | High | Unsustainable operations | Automation; Efficient tools; Community moderation. |
| EA/FIFA license issues | High | Low | Legal challenges | Legal consultation; Review terms; Position as community tool. |
| Competitor launch | Medium | Medium | Market share loss | Continuous innovation; User feedback loops; SEO optimization. |

## 9. Development Roadmap

**Phase 1 – MVP**  
- Core league system.  
- Basic streaming integration.  

**Phase 2 – Competitive Integrity**  
- Skill rating refinement.  
- Dispute automation.  

**Phase 3 – Growth & Monetization**  
- Paid leagues.  
- Sponsorships.  
- API access.  

## 10. Open Questions

- What FC 26 and FC 25 player data is accessible via EA?  
- Should cross-platform leagues be separated or merged?  
- Entry fees vs free leagues?  

## 11. Appendix

- Glossary.  
- League rules template.  
- Rating algorithm documentation (future).  

End of PRD

