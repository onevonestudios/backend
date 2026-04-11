# Club badge library (VOD crest matching)

Place **reference crest images** here for `TeamCrestDetectionService` to match against FC scoreboard crops.

## Naming

- **Filename stem = club slug** used in `TeamDetectionResult.detectedClubKey` / `ConfirmedTeamSelection.clubKey` (e.g. `real_madrid.png` → `real_madrid`).
- Extensions: **`.png`**, **`.webp`**, **`.jpg`**, **`.jpeg`** (case-insensitive).

## Configuration

Set in `backend/.env`:

```bash
CLUB_BADGE_LIBRARY_PATH=assets/club-badge-library
```

Path is resolved relative to the **process working directory** (usually the `backend/` folder when you run `nest start`).

## Images

Use **square or near-square** crests at moderate resolution; each file is resized internally to **8×8** greyscale for average-hash comparison. Prefer clean, centered badges similar to in-game HUD size.

## Obtaining crest images

Club crests are **trademarked**. This repo does **not** ship thousands of logo files, and you should not bulk-scrape random sites into the library without checking **copyright, trademark, and the source’s terms of use**.

Practical options:

1. **Sports data APIs** (common approach): Subscriptions such as [API-Football](https://www.api-football.com/) expose **team logo URLs** per league/team. You remain responsible for complying with their license (caching, attribution, redistribution). This repo includes a helper that builds `crest-urls.json` from their API (see below), then run `yarn fetch-club-crests`.
2. **Your own EA FC / asset pipeline**: Some teams extract reference art from a **personal** game install for internal matching only; redistributing those assets is generally not allowed.
3. **Curated subset**: Add images only for clubs you actively verify; the matcher ignores missing files.
4. **Wikimedia Commons**: Some clubs have freely licensed logos; coverage is uneven and usage rules vary by file.

### API-Football → `crest-urls.json`

1. Add to `backend/.env`:

   ```bash
   API_FOOTBALL_KEY=your_key_here
   # Optional:
   # API_FOOTBALL_SEASON=2025
   # All competitions for that season (GET /leagues), merged with any ids below:
   # API_FOOTBALL_ALL_LEAGUES=1
   # API_FOOTBALL_LEAGUE_IDS=39,140,78,61,135
   # Default cap: 10 requests/minute (6s min between request starts). Raise if your plan allows:
   # API_FOOTBALL_MAX_REQUESTS_PER_MINUTE=10
   # Extra pause after that spacing (optional):
   # API_FOOTBALL_DELAY_MS=0
   # RapidAPI subscribers: API_FOOTBALL_AUTH=rapidapi
   ```

2. From `backend/`:

   ```bash
   yarn build-crest-urls-api-football -- --dry-run
   yarn build-crest-urls-api-football
   # Every league the API lists for that season (slow; respects rate limit):
   yarn build-crest-urls-api-football -- --all-leagues
   ```

   The script loads `clubs.json`, pulls teams (with logos) for the configured leagues/season, and matches rows where `slugify(club.name)` equals `slugify(API team name)`. Unmatched clubs stay without URLs (often naming differs, e.g. abbreviations). Use `--merge` to keep existing manual entries in `crest-urls.json` and overlay API matches.

3. Then download files:

   ```bash
   yarn fetch-club-crests
   ```

### Download helper (manual URLs)

1. Create `crest-urls.json` in this folder (not committed unless you intend to):

   ```json
   {
     "real_madrid": "https://example.com/path/to/real_madrid.png",
     "fc_barcelona": "https://example.com/path/to/barca.png"
   }
   ```

   Keys must be **slugs** from `clubs.json` (`[a-z0-9_]+`).

2. From `backend/`:

   ```bash
   yarn fetch-club-crests
   ```

   Re-download overwrites only with `yarn fetch-club-crests -- --force`. Test a small batch with `yarn fetch-club-crests -- --limit 10`.
