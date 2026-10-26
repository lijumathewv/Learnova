# Payments, Teacher Marketplace and Classroom Flows

## Payment adapter
Define `createOrder`, `verifyWebhook`, `getPaymentStatus`, `refund`, `createPayout`, `getPayoutStatus`. Provider selection and mobile store rules remain open. Do not assume a web payment gateway may be used for all in-app digital purchases. Validate applicable Google Play / Apple policies and Indian regulatory/tax obligations before shipping.

## Credit purchase
Server creates priced order -> client completes supported checkout -> signed webhook received -> event deduplicated -> order marked paid -> credits granted in same logical workflow exactly once -> receipt generated. Client success callback alone must never grant credits. Webhook replay must be safe.

## Subscription
Store provider billing reference, billing period, plan snapshot and entitlement grant. Renewal/expiration via verified provider events, reconciled with provider API. Grace periods, quota rollover, proration, cancellation and refund policies pending product approval. Never infer subscription status from a client receipt alone.

## Teacher onboarding
Application -> verification documents stored privately -> independent eligibility review -> registration fee if policy requires -> approval -> profile published. Fee payment never automatically confers approval. Admin actions audited. Identity and contact details not exposed in public API.

## Booking state machine
AVAILABLE -> HELD (short TTL) -> PAYMENT_PENDING -> CONFIRMED -> IN_PROGRESS -> COMPLETED -> SETTLEMENT_PENDING -> SETTLED. Other terminal branches: EXPIRED, CANCELLED, NO_SHOW, REFUNDED, DISPUTED. Teacher slot is locked transactionally, preventing double booking. Reconcile uncertain payment before release/confirmation.

## Classroom
Short-lived LiveKit tokens bound to authorized booking and room, issued only within allowed join window. Participant roles, attendance events and disconnect recovery. Chat filtering detects phone numbers, emails, URLs and other direct-contact patterns; report/block tools and rate limits. Spoken or visually displayed contact details cannot be guaranteed to be prevented. Recording and transcription disabled by default pending consent and policy review.

## Earnings and payouts
After eligible lesson completion and dispute window, calculate gross, commission, applicable taxes/fees and teacher net using a versioned settlement policy. Use integer minor units, record ledger events and reconcile provider payouts. Do not treat a booking payment as immediately available for teacher withdrawal. Refunds and chargebacks create explicit reversal entries.
