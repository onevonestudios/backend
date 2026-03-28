# Marketplace Listing & Buying Flow — End-to-End

## Background

The promotional card marketplace schema and Stripe payment logic already exist in the codebase. The [createListing](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/promotional-cards/promotional-cards.service.ts#646-698), [cancelListing](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/promotional-cards/promotional-cards.service.ts#699-732), [createPaymentIntentForMarketplaceListing](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/payment/payment.service.ts#421-516), and [fulfillMarketplacePurchaseFromPaymentIntent](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/promotional-cards/promotional-cards.service.ts#800-938) methods are all implemented. **What is missing** is a zero-trust OTP verification gate for:

1. **Listing** — a seller must confirm via OTP before a card is listed
2. **Buying** — a buyer must confirm via OTP before the Stripe checkout begins

Currently both flows happen with a single API call (no identity re-verification). This plan introduces OTP-gated 2-step flows on both backend and frontend, following the exact pattern already used by the withdrawal flow ([sendWithdrawalOtp](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/payment/wallet.controller.ts#65-77) → `confirmWithdrawalWithOtp`).

---

> [!IMPORTANT]
> **OTP type enum change requires a database migration.** Since the project uses Prisma, a migration will be generated and run locally. On production, the migration should be applied via the existing `prisma migrate deploy` step before deploying new code.

---

## Proposed Changes

### Backend

---

#### Prisma Schema

##### [MODIFY] [schema.prisma](file:///Users/chidi/Documents/codebase/onevonestudios/backend/prisma/schema.prisma)

- Add two new values to `OtpType` enum:
  - `MARKETPLACE_LIST_CONFIRMATION`
  - `MARKETPLACE_BUY_CONFIRMATION`
- Add two new values to `NotificationType` enum:
  - `MARKETPLACE_LISTED`
  - `MARKETPLACE_PURCHASED`

Then run:
```bash
cd backend && npx prisma migrate dev --name add_marketplace_otp_types
```

---

#### Promotional Cards Service

##### [MODIFY] [promotional-cards.service.ts](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/promotional-cards/promotional-cards.service.ts)

Add **4 new public methods** following the withdrawal OTP pattern:

1. **`sendListingOtp(userId, cardInstanceId, priceCents)`**
   - Validates card is `OWNED` and belongs to user
   - Validates `priceCents >= minPrice` (same logic as [createListing](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/promotional-cards/promotional-cards.service.ts#646-698))
   - Fetches user email from DB
   - Creates [Otp](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/common/utils/otp.util.ts#5-12) record type=`MARKETPLACE_LIST_CONFIRMATION`, `metadata: { cardInstanceId, priceCents }`, expiry 15 min
   - Emits `marketplace.listing.otp` event (for email)
   - Returns `{ ok: true }` — never reveals if email exists

2. **`confirmListingOtp(userId, otpCode)`**
   - Fetches pending, unused, non-expired OTP of type `MARKETPLACE_LIST_CONFIRMATION` for `userId`
   - bcrypt-verifies `otpCode` against stored hash
   - Reads `metadata.cardInstanceId` and `metadata.priceCents` from OTP record
   - Marks OTP as `used=true`
   - Calls existing [createListing(userId, cardInstanceId, priceCents)](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/promotional-cards/promotional-cards.service.ts#646-698) inside a transaction
   - Returns the new listing

3. **`sendBuyOtp(userId, listingId)`**
   - Validates listing is `ACTIVE` and buyer is not the seller
   - Fetches buyer email from DB
   - Creates [Otp](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/common/utils/otp.util.ts#5-12) record type=`MARKETPLACE_BUY_CONFIRMATION`, `metadata: { listingId }`, expiry 15 min
   - Emits `marketplace.buy.otp` event (for email)
   - Returns `{ ok: true }`

4. **`confirmBuyOtp(userId, otpCode)`**
   - Fetches pending, unused, non-expired OTP of type `MARKETPLACE_BUY_CONFIRMATION` for `userId`
   - bcrypt-verifies `otpCode` against stored hash
   - Reads `metadata.listingId`
   - Marks OTP as `used=true`
   - Calls existing `paymentService.createPaymentIntentForMarketplaceListing(listingId, userId)`
   - Returns `{ clientSecret, paymentIntentId }`

---

#### Promotional Cards Controller

##### [MODIFY] [promotional-cards.controller.ts](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/promotional-cards/promotional-cards.controller.ts)

Add 4 new endpoints (all authenticated with `JwtAuthGuard`):

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/promotional-cards/marketplace/listings/send-otp` | Request listing OTP |
| `POST` | `/promotional-cards/marketplace/listings/confirm` | Confirm OTP → create listing |
| `POST` | `/promotional-cards/marketplace/listings/:id/buy/send-otp` | Request buy OTP |
| `POST` | `/promotional-cards/marketplace/listings/:id/buy/confirm` | Confirm OTP → get Stripe clientSecret |

**Remove** old direct endpoint: `POST /promotional-cards/marketplace/listings` (the no-OTP version).  
**Keep** the `DELETE /marketplace/listings/:id` (cancel listing — no OTP needed, only affects owner's listing).

> [!WARNING]
> Removing the direct listing endpoint is a **breaking change** for the frontend. Both will be updated together so no regression occurs. If there are other consumers of this API (e.g. mobile apps), they would need to be updated too.

---

#### Email Events

##### [MODIFY] [common/events](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/common)

Add two new event classes (following existing `UserCreatedEvent`, `PasswordResetRequestedEvent` pattern):
- `MarketplaceListingOtpEvent(user, otpCode, cardLabel, priceCents)`
- `MarketplaceBuyOtpEvent(user, otpCode, listingId, cardLabel, priceCents)`

Wire up email listeners in the notification/email handler module to send templated emails.

---

### Frontend

---

#### API Slice

##### [MODIFY] [promotionalCardsApiSlice.ts](file:///Users/chidi/Documents/codebase/onevonestudios/frontend/lib/redux/features/promotional-cards/promotionalCardsApiSlice.ts)

Add 4 mutations:
```typescript
sendListingOtp: builder.mutation<{ ok: true }, { cardInstanceId: string; priceCents: number }>
confirmListing: builder.mutation<ListingDto, { otp: string }>
sendBuyOtp: builder.mutation<{ ok: true }, { listingId: string }>
confirmBuyOtp: builder.mutation<{ clientSecret: string; paymentIntentId: string }, { listingId: string; otp: string }>
```

Remove `createMarketplaceListing` mutation (or keep as internal — it will no longer be used directly by UI).

---

#### Dashboard Promotional Cards Page

##### [MODIFY] [page.tsx](file:///Users/chidi/Documents/codebase/onevonestudios/frontend/app/dashboard/promotional-cards/page.tsx)

Replace the current 1-step listing dialog with a **2-step OTP dialog**:

**Step 1 — Price Entry:**
- Enter asking price (with minimum validation)
- "Send Verification Code" button → calls `sendListingOtp`
- Shows countdown: *"Code sent to your email. Expires in 15:00"*

**Step 2 — OTP Entry:**
- 6-digit OTP input field
- "Confirm Listing" button → calls `confirmListing(otp)`
- "Resend Code" link (re-calls `sendListingOtp` with same params)  
- On success: toast success, close dialog, invalidate [PromotionalCards](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/promotional-cards/promotional-cards.service.ts#47-940) cache

---

#### Store Page — Marketplace Tab

##### [MODIFY] [page.tsx](file:///Users/chidi/Documents/codebase/onevonestudios/frontend/app/store/page.tsx)

Replace current 1-step "Buy Now" → immediate Stripe checkout with a **2-step OTP dialog**:

**Step 1 — Buy confirmation:**
- "Buy Now" click → calls `sendBuyOtp(listingId)`
- Opens dialog showing card details, seller info, price
- Shows: *"A verification code has been sent to your email"*
- 6-digit OTP input

**Step 2 — OTP confirmed → Stripe:**
- "Confirm Purchase" button → calls `confirmBuyOtp({ listingId, otp })`
- On success: receives `clientSecret` → immediately opens Stripe `Elements` checkout within same dialog
- On Stripe success: toast completion, close dialog, invalidate [PromotionalCards](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/promotional-cards/promotional-cards.service.ts#47-940)

---

## Security Properties

| Threat | Mitigation |
|--------|-----------|
| CSRF / session hijack | OTP ties action to email address, not session alone |
| Replay attack | OTP marked `used=true` on first verification |
| Brute force | bcrypt hash; rate limiting exists on auth endpoints |
| Stale price tampering | `priceCents` stored in OTP metadata, never re-sent from client |
| Buyer spoofing | OTP tied to `userId`; PI metadata carries `userId` verified on webhook |
| Seller buying own listing | Backend [createPaymentIntentForMarketplaceListing](file:///Users/chidi/Documents/codebase/onevonestudios/backend/src/payment/payment.service.ts#421-516) already throws if `seller === buyer` |
| OTP sniffing | Code never stored in plaintext; email channel is TLS-secured |
| Checkout reservation race | Existing 15-min `checkoutReservedUntil` lock on listing remains |

---

## Verification Plan

### Automated — Prisma Schema
```bash
cd /Users/chidi/Documents/codebase/onevonestudios/backend
npx prisma validate
```

### Automated — TypeScript compilation
```bash
cd /Users/chidi/Documents/codebase/onevonestudios/backend
npx tsc --noEmit

cd /Users/chidi/Documents/codebase/onevonestudios/frontend
npx tsc --noEmit
```

### Automated — Existing backend tests (should still pass)
```bash
cd /Users/chidi/Documents/codebase/onevonestudios/backend
bun test
```

### Manual — Listing Flow
1. Log in as **Player A** on the frontend
2. Navigate to `/dashboard/promotional-cards`
3. Find a card with status `OWNED` → click **Sell Pass**
4. Enter a valid asking price → click **Send Verification Code**
5. Check email inbox for Player A — confirm OTP arrives
6. Enter the 6-digit code → click **Confirm Listing**
7. Verify card status flips to **LISTED** in the UI
8. Verify listing appears on `/store` → Marketplace tab

### Manual — Buying Flow
1. Log in as **Player B** (different account)
2. Navigate to `/store` → Marketplace tab
3. Click **Buy Now** on Player A's listing
4. Verify OTP dialog opens and code is sent to Player B's email
5. Enter the 6-digit OTP → click **Confirm Purchase**
6. Verify Stripe checkout panel opens with correct amount
7. Complete payment with Stripe test card `4242 4242 4242 4242`
8. Verify card appears in Player B's `/dashboard/promotional-cards`
9. Verify Player A's wallet receives proceeds (minus platform fee)

### Manual — Security Checks
- **Replay:** Enter the same OTP a second time → expect *"Invalid or expired OTP"*
- **Expired OTP:** Wait 15+ minutes and try OTP → expect error
- **Self-buy:** Try to initiate buy on own listing — expect backend 404
- **Wrong price:** Modify client-side price and attempt listing → backend rejects because price is stored in OTP metadata (set at `sendListingOtp` time)
