# Promotional Cards — PRD, detailed user stories, and implementation plan

## Feature summary

The product uses **four skill tiers** (Elite, Advanced, Intermediate, Beginner) and **four division tiers** (Premier, Regional, Conference, Academy), mapped in code to `SkillTier` and `TierType`. **Promotion and relegation** already run at league season end (including **top 3** / **bottom 3** when enough players exist).

**Promotional Cards** are a new asset: finishing **top 3** in a league earns a scarce access token that represents **eligibility** to move up (division or tier). To register for the target league path, a player **surrenders** (burns) a matching card and **pays the full entry fee** (see [Fee model decision](#fee-model-decision-stakeholder-sign-off)). Cards may also be **sold in the store** and **traded** on an in-platform marketplace. Each card is scoped to a **specific skill tier + division** pair; a player **cannot apply** a card for a skill tier **above** their current `User.skillTier` (they may still **own** such a card if product allows marketplace purchases).

---

## Feature vision & economy design

Promotional Cards are **scarce access tokens** (not discounts) earned by **performance**. They function as “**Wolf Badges**” — proof that you survived the pack and earned the right to compete in the next higher league.

### Core rules (confirmed)

- **Access only (no discount):** Cards provide **eligibility** only. Players still pay the **full entry fee** of the target league.
- **Scoped access:** Each card is tied to exactly one `(SkillTier, TierType)` pair (e.g., Elite · Premier, Advanced · Conference).
- **No tier skipping:** A player cannot apply a card whose `SkillTier` is **higher** than their current `User.skillTier`.
- **Tradable:** Cards can be listed and traded on the in-platform marketplace.
- **Surrender = burn:** Using a card for registration permanently consumes it (removed from circulation).
- **Player choice:** Players choose to **climb** (use) or **cash out** (sell).

This creates a mini-economy loop: **skill → asset → choice → liquidity → revenue** for both players and 1v1 — without pay-to-win discounts.

---

## Key improvements & loophole fixes (critical analysis)

This section translates economy risk into enforceable product + backend rules.

### Anti-abuse and integrity controls

| Risk | Mitigation (MVP) | Enforced where |
|------|-------------------|----------------|
| **Smurfing / farming** | Mint only when season meets **eligibility threshold** (e.g., `players > 5`) and promotion/relegation actually triggers. Optional: require an **anti-cheat / minimum activity score** to be eligible for minting. | Backend minting in `processSeasonEnd` + stats rules |
| **Tier skipping** | Strict server-side ordering check for `SkillTier` (Beginner < Intermediate < Advanced < Elite). Block apply if `card.skillTier > user.skillTier`. | Backend registration validation |
| **Fraud on payment failure / abandoned checkout** | Escrow-style flow: reserve/lock card during checkout; consume only on payment success; auto-release on payment failure/timeout. | Backend transactional state machine + webhook |
| **Wash trading / manipulation** | Minimum **listing delay** (e.g., 48 hours after mint/transfer before list) + platform fee; add suspicious activity monitoring (price spikes, rapid buy/sell loops, linked accounts). | Backend listing rules + monitoring jobs |
| **Inflation** | Supply bounded: only top 3 per eligible league per season. Optional: rarity tags by placement (Gold for 1st, Silver for 2nd/3rd) for UX and pricing psychology. | Product policy + catalog/display |
| **Money laundering** | Marketplace purchases flow through Stripe + wallet ledger. Add withdrawal limits; require KYC for large withdrawals (phase). | Payments + wallet + compliance |
| **Hoarding / dead supply** | Optional: cards expire after **2 full seasons** (configurable). Expired cards become unusable (cannot list/consume). | Backend validation + scheduled expiry |

### Policy notes / recommended defaults

- **Listing delay:** 48 hours is a strong default; implement as `listedAt >= acquiredAt + delay`.
- **Platform fee:** Recommend a % fee (see revenue model) to disincentivize wash trading and fund operations.
- **Expiry:** Optional; if adopted, must be explicit in UI/terms and exposed in card metadata (`expiresAt`).

---

## System context (implementation anchors)

| Area | Location |
|------|----------|
| Top 3 at season end | [`backend/src/promotion-relegation/promotion-relegation.service.ts`](../src/promotion-relegation/promotion-relegation.service.ts) — `processSeasonEnd` |
| League / season pricing | [`backend/prisma/schema.prisma`](../prisma/schema.prisma) — `League`, `SeasonTier`, `LeagueRegistration`, `Payment` |
| Registration + Stripe | [`backend/src/leagues/leagues.service.ts`](../src/leagues/leagues.service.ts), [`backend/src/payment/payment.service.ts`](../src/payment/payment.service.ts) |
| Player skill tier | `User.skillTier` in schema |
| Store UI (placeholder) | [`frontend/app/store/page.tsx`](../../frontend/app/store/page.tsx) |

---

## Fee model decision (stakeholder sign-off)

**Confirmed: Model B — Eligibility gate only.** Interpretation of “surrender the card **and** pay the entry fee”:

| Model | Behavior |
|-------|----------|
| **A — Voucher (not used)** | Card **face value** offsets league entry fee up to the fee for that tier; user pays `max(0, entryFeeCents − cardValueCents)`; card consumed on successful registration. |
| **B — Eligibility-only (selected)** | Card is a **gate** only; user pays **full** entry fee in cash; card is consumed (burned) on use. Any “value” displayed is informational/market-driven, not a discount. |

**Implications:** Payment math and copy should reflect that Promotional Cards are **not discounts**. Registration requires a valid card (when gated) **and** full entry fee settlement.

---

## Detailed user stories

Stories use IDs for traceability: `PC-{Epic}.{Story}`.

### Epic 1 — Earn cards from competition

#### PC-1.1 — Mint card for top-3 finish (season end)

**As a** player who competed in a league season  
**I want** to receive a Promotional Card when I finish in the **top 3** on the final table (when promotion/relegation rules apply)  
**So that** my performance is reflected as a usable or sellable asset for the next step in my path.

**Scenarios**

1. **Given** league season end is processed and I am ranked 1st, 2nd, or 3rd by existing stats ordering (`points`, `goalsFor`, `goalsAgainst`)  
   **When** `processSeasonEnd` completes successfully for that `LeagueSeason`  
   **Then** I receive **one** new promotional card instance with provenance `EARNED`, scoped to **my current league’s** `(skillTier, tierType)` (i.e., the card I earned is “for” the tier/division I proved myself in).

2. **Given** the league has **5 or fewer** players (no promotion/relegation applied)  
   **When** season end runs  
   **Then** **no** promotional card is minted for top 3 *or* product explicitly defines an exception (document in open questions if we mint anyway).

3. **Given** the league is in the **top 3 skill tiers** and **top 3 divisions** (e.g., SkillTier ∈ {Intermediate, Advanced, Elite} and TierType ∈ {Conference, Regional, Premier})  
   **When** season end runs  
   **Then** top 3 finishers each mint their respective card for that league’s tier/division.

4. **Given** the league is in the **lowest skill tier** or **lowest division** (e.g., Beginner and/or Academy)  
   **When** season end runs  
   **Then** no Promotional Cards are minted (economy supply is intentionally limited to the top 3 tiers/divisions).

**Acceptance criteria**

- [ ] Card minting is tied to the same preconditions as promotion processing (or explicitly documented if broader).
- [ ] Each of top 3 receives at most **one** card per completed season for that league season (no duplicates on retry).
- [ ] Optional link from card to `sourceLeagueSeasonId` / `fromLeagueId` for support and display.
- [ ] Idempotent: re-running season end for the same completed season does **not** create duplicate cards (unique constraint or idempotency key).
- [ ] Minting occurs **only at season end**.
- [ ] Minting is restricted to leagues in the **top 3 skill tiers** and **top 3 divisions** (lowest tier/division do not mint).

**Dependencies:** Prisma models for card catalog + instance; hook in or after [`PromotionRelegationService.processSeasonEnd`](../src/promotion-relegation/promotion-relegation.service.ts).

---

#### PC-1.2 — Card encodes tier scope and value

**As a** product owner  
**I want** each card to record **skill tier**, **division tier** (`TierType`), and **value** used at settlement  
**So that** registration, store pricing, and marketplace listings stay consistent.

**Acceptance criteria**

- [ ] Card type or instance stores `(skillTier, tierType)` unambiguously.
- [ ] `valueCents` (and currency) is either snapshotted at mint or derived from a pinned `seasonId` + `SeasonTier.entryFeeCents` per policy.
- [ ] Display copy can explain “Advanced · Conference” (example) without leaking internal enum names to users if undesired.
- [ ] Each card instance has a **unique verification code** (example format: `QURWQU5DRU`, `SU5URVJNRU`) used for authenticity checks.
- [ ] The card’s **QR code embeds this verification code** so it can be scanned for verification (e.g., QR payload contains `code=<verificationCode>` plus optional non-PII metadata).

---

#### PC-1.3 — Player notified of earned card

**As a** player  
**I want** to be notified when I earn a promotional card  
**So that** I know to use or list it before registration windows close.

**Acceptance criteria**

- [ ] Notification (in-app and/or email) fires once per minted card (or batched per season end).
- [ ] Message includes tier label and optional link to inventory.

**Dependencies:** Existing notification/email patterns in the backend.

---

### Epic 2 — Inventory and discovery

#### PC-2.1 — View all my cards

**As a** player  
**I want** to see a list of my promotional cards grouped by status (e.g. available, listed, consumed)  
**So that** I can plan registration or sales.

**Scenarios**

1. **Given** I own two `OWNED` cards and one `CONSUMED`  
   **When** I open “My promotional cards”  
   **Then** I see all three with clear status, face value, and tier labels.

**Acceptance criteria**

- [ ] API returns only the authenticated user’s instances.
- [ ] Consumed cards show `consumedAt` and optional `leagueRegistrationId` / league name (if not PII-sensitive).

---

#### PC-2.2 — Card detail view

**As a** player  
**I want** a detail view for a single card  
**So that** I see eligibility rules, value, provenance (earned vs bought), and whether I can **apply** it now.

**Acceptance criteria**

- [ ] If `card.skillTier` > `user.skillTier`, UI shows **cannot use until you reach {tier}** (apply button disabled).
- [ ] If card is `LISTED`, detail shows listing state and price.

---

#### PC-2.3 — Empty and error states

**As a** player with no cards  
**I want** a helpful empty state  
**So that** I know I can earn cards via competition or buy from the store.

**Acceptance criteria**

- [ ] Copy explains earn path (top 3) and store path without promising dates if store is not live.

---

### Epic 3 — Tier and eligibility rules

#### PC-3.1 — Server blocks applying card above player tier

**As a** system  
**I want** to reject registration attempts that use a card whose **skill tier** is above the user’s `User.skillTier`  
**So that** players cannot skip the skill progression gate.

**Scenarios**

1. **Given** `User.skillTier === ADVANCED` and I own an **Elite**-scoped card  
   **When** I call register with that card for an Elite league  
   **Then** the API returns **4xx** with a clear error code/message.

**Acceptance criteria**

- [ ] Ordering matches `SkillTier` enum order (Beginner < Intermediate < Advanced < Elite).
- [ ] Check is enforced server-side (UI-only is insufficient).

---

#### PC-3.2 — Holding vs using (marketplace purchases)

**As a** player below the card’s skill tier  
**I want** to **own** a card I bought on the marketplace (if product allows)  
**So that** I can use it after I rank up.

**Acceptance criteria**

- [ ] Purchase flow allows transfer into my inventory regardless of `User.skillTier` **if** product confirms this policy.
- [ ] Apply flow still blocked per PC-3.1.

**Open product tie-in:** Confirm with stakeholders (see [Open questions](#open-questions)).

---

#### PC-3.3 — Card must match target league

**As a** system  
**I want** the surrendered card’s `(skillTier, tierType)` to match the **target league’s** season tier and division tier  
**So that** cards cannot unlock the wrong competition.

**Acceptance criteria**

- [ ] Mismatch returns **4xx**; no partial registration or payment without valid card when required.

---

### Epic 4 — League registration (surrender + payment)

#### PC-4.1 — Register with selected card

**As a** player registering for a league that **requires** a promotional card  
**I want** to select **one** eligible owned card and complete checkout  
**So that** I am registered after surrender and payment succeed.

**Scenarios**

1. **Given** I have an eligible `OWNED` card and the league requires a card  
   **When** I submit registration with `promotionalCardInstanceId`  
   **Then** the card moves to `CONSUMED` (or pending consumption tied to registration per design) **only** after successful payment under the chosen fee model.

2. **Given** I do not pass a card when one is required  
   **Then** registration is rejected before payment.

**Acceptance criteria**

- [ ] Card consumption and `LeagueRegistration` + `Payment` updates occur in **one transaction** (or compensating saga) to avoid lost cards or unpaid regs.
- [ ] **Selected model (Eligibility-only):** PaymentIntent amount equals full `entryFee`; card is consumed (burned) on success.
- [ ] **Not used (Voucher):** If voucher behavior is ever enabled later, it must be explicitly versioned and documented; do not mix the models silently.

---

#### PC-4.2 — Reconcile payment failure after card reserved

**As a** player  
**If** payment fails after a card was reserved  
**I want** my card returned to `OWNED`  
**So that** I am not charged a lost asset.

**Acceptance criteria**

- [ ] No `CONSUMED` state unless registration is paid (eligibility-only model).
- [ ] Document timeout behavior for abandoned checkouts.

---

#### PC-4.3 — Optional registration without card when not required

**As a** player  
**I want** to register for leagues that do **not** require a promotional card using the existing flow  
**So that** current behavior is unchanged where cards are not gated.

**Acceptance criteria**

- [ ] Feature flag or league/rule config defines which leagues require a card.
- [ ] Existing registrations without card continue to work.

---

### Epic 5 — Store (primary sale)

#### PC-5.1 — Browse promotional card SKUs

**As a** player  
**I want** to browse fixed-price promotional card products in the store  
**So that** I can buy access even without finishing top 3.

**Acceptance criteria**

- [ ] Catalog lists SKU, display price, and `(skillTier, tierType)` in user language.
- [ ] Out-of-stock / disabled SKUs hidden or clearly marked.

---

#### PC-5.2 — Purchase flow completes with minted instance

**As a** player  
**When** I pay for a store SKU  
**I want** a new `PURCHASED_STORE` instance in my inventory  
**So that** I can use or resell it.

**Acceptance criteria**

- [ ] Stripe metadata includes `purpose: 'promotional_card_purchase'` (or equivalent) and SKU/instance reference.
- [ ] Webhook idempotency: duplicate events do not mint twice.

---

#### PC-5.3 — Admin catalog management (phase optional)

**As an** admin  
**I want** to enable/disable SKUs and map them to `(skillTier, tierType)` and season pricing  
**So that** operations can tune monetization without deploys.

**Acceptance criteria**

- [ ] Admin-only endpoints or admin UI; audit log on changes.

---

### Epic 6 — Marketplace (secondary sale)

#### PC-6.1 — List owned card for resale

**As a** seller  
**I want** to list an `OWNED` card at **base price** or with **markup**  
**So that** I can profit from demand.

**Scenarios**

1. **Given** minimum margin is **10%** above base  
   **When** I set price at base + 9%  
   **Then** validation fails with a clear message.

**Acceptance criteria**

- [ ] Only `OWNED` cards can be listed; not `CONSUMED` or already `LISTED`.
- [ ] Minimum margin is config-driven (e.g. 5–10% band per environment).

---

#### PC-6.2 — Delist or update listing

**As a** seller  
**I want** to cancel or change my listing while unsold  
**So that** I retain control until purchase.

**Acceptance criteria**

- [ ] Concurrent purchase cannot succeed after successful delist (optimistic locking or status checks).

---

#### PC-6.3 — Buy listed card

**As a** buyer  
**I want** to purchase a listed card  
**So that** ownership transfers to me.

**Acceptance criteria**

- [ ] Atomic: buyer charged, seller credited per settlement policy, card `userId` updated, listing closed; no double sale.
- [ ] Platform fee documented (percentage or flat).

---

#### PC-6.4 — Settlement model

**As** finance/ops  
**We need** a documented MVP for seller proceeds:

- **MVP internal:** credit `UserWallet` (align with [`UserWallet`](../prisma/schema.prisma) / withdrawals).
- **Scale:** Stripe Connect for off-platform payouts (phase C+).

**Acceptance criteria**

- [ ] Document chosen path in runbook; stories above reference it.

---

### Epic 7 — Admin and support

#### PC-7.1 — Support view of user card history

**As a** support agent  
**I want** to see issuance, transfers, consumption, and payments for a user  
**So that** I can resolve disputes.

**Acceptance criteria**

- [ ] Admin or support tool can query by `userId` and card id.

---

#### PC-7.2 — Manual void or adjustment

**As an** admin  
**I want** to void a card in fraud or bug cases  
**So that** the economy stays consistent.

**Acceptance criteria**

- [ ] `VOIDED` cards cannot be listed or consumed; action is audited.

---

## Implementation plan (phased)

**Phase A — Backend core:** Prisma catalog + instance models; mint on season end; registration integration + APIs (`GET /me/promotional-cards`, register payload extension).

**Phase B — Store:** Catalog API, Stripe checkout/webhook, mint `PURCHASED_STORE`.

**Phase C — Marketplace:** Listings, purchase, wallet settlement; optional Stripe Connect later.

**Phase D — Frontend:** Profile/inventory, league registration UI, store and marketplace pages.

```mermaid
flowchart LR
  subgraph seasonEnd [Season end]
    PR[promotion-relegation.processSeasonEnd]
    PR --> Mint[Mint earned card instances]
  end
  subgraph reg [Registration]
    R[registerForLeague]
    R --> Validate[Validate card plus tier rules]
    Validate --> Pay[Stripe amount per fee model]
    Validate --> Consume[Consume card instance]
  end
  subgraph commerce [Commerce]
    Store[Store purchase]
    MP[Marketplace transfer]
    Store --> MintStore[Mint purchased instance]
    MP --> Transfer[Transfer ownership]
  end
```

---

## Non-functional requirements

- **Idempotency:** Season end, Stripe webhooks, and marketplace purchase handlers must be safe under retries.
- **Audit:** Card state changes linked to `LeagueRegistration`, `Payment`, and admin actor where applicable.
- **Concurrency:** Listing + buy must prevent double sale of one instance.

---

## Open questions

- Should cards **expire** per top-level `Season`, or remain valid until used?
- Confirm **PC-1.1** behavior when `statistics.length <= 5` (no cards vs still award).
- Confirm **PC-3.2**: marketplace buyers below card tier may **hold** Elite cards.
- Marketplace: **wallet-only MVP** vs **Stripe Connect** timeline.
- Tax/VAT and regional pricing for digital goods (store + marketplace).

---

## Revenue model (win-win for players & company)

The goal is a sustainable marketplace where players can monetize skill and 1v1 earns recurring revenue without discounting competition.

| Revenue stream | Rate / amount | Who benefits | Notes |
|---|---:|---|---|
| Marketplace platform fee | **12%** per sale | **1v1** (seller receives 88%) | Primary recurring revenue; also discourages wash trading. |
| Store direct sales | **100%** of SKU price | **1v1** | Optional limited drops; does not reduce league entry fees. |
| Optional listing fee | **$1–$2** flat | **1v1** | Discourages spam; consider only if liquidity suffers. |
| Future royalty (resale) | **5%** per resale | **1v1 + original earner** (split) | Phase C+; align with legal/compliance. |
| Sponsored / branded cards | Upfront sponsor payment | **1v1 + players** | “Nike Elite Card” style partnerships; must remain cosmetic + access-scoped. |
| Card staking (future) | XP / cosmetic perks | **players** | Extra utility without pay-to-win discounts. |

**Expected outcome:** Players earn real money from skill, and 1v1 earns a steady cut without creating a pay-to-win entry-fee discount dynamic.

---

## Document history

| Version | Notes |
|---------|--------|
| 1.0 | Initial PRD, user stories, and plan |
| 1.1 | Detailed user stories (Given/When/Then, AC, scenarios) |
| 1.2 | Economy vision + confirmed access-only fee model + anti-abuse controls + revenue model |
