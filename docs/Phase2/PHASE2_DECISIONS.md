# Decisions and Dependencies Remaining

## Blocking before implementation of relevant features
1. **Pilot curriculum:** CBSE, English/Malayalam are provisional; confirm initial grade subset, subjects, supported content rights and learning outcomes.
2. **Minor consent:** Confirm age gate, guardian identity/consent method, account control, data deletion/retention after legal review.
3. **Mobile billing:** Decide payment provider(s), product classification for AI credits/subscriptions, and app-store compliant purchase flow separately for iOS and Android.
4. **Subscription policy:** Monthly quota, credit precedence, rollover, expiry, cancellation, renewal, refunds, grace period.
5. **Teacher business policy:** Registration fee, commission rate/tax basis, KYC, cancellation/no-show, dispute period, payout threshold and schedule.
6. **AI pricing:** Credit unit definition, trial allocation, per-model rates, markup, budget caps, safety policy, provider fallback.
7. **Launch sequencing:** Whether web, Android and iOS must ship on the same date; web-first admin access; parity matrix.

## Non-blocking architecture assumptions
- India-only INR at launch, but persist currency codes.
- Recording off; teacher contact details private; 30/60-minute lesson offerings.
- Infrastructure and provider selection are proposals, not procurement decisions.

## Approval checklist
- [ ] Product owner approves ADR-001 through ADR-010 or requests changes.
- [ ] Product owner selects curriculum pilot and target languages.
- [ ] Legal/privacy review defines child account and consent policy.
- [ ] Billing and marketplace provider feasibility confirmed.
- [ ] Financial policy decisions documented as versioned configuration.
- [ ] Phase 3 repository setup authorized.
