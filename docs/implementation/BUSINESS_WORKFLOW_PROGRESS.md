# Learnova / QualAI Business Workflow Progress

## BW-01 Student registration and authentication

Status: VERIFIED

- Registration, verification, login and protected routes are implemented.
- Frontend auth forms remain partially unwired.

## BW-02 Guardian verification and consent

Status: IN_PROGRESS

- Guardian linking, consent and withdrawal APIs exist.
- Synthetic production-inaccessible verification fixture is not yet connected to the real acceptance workflow.
- No AI_TUTORING consent currently exists for the synthetic student.

## BW-03 Automatic QualAI provisioning

Status: VERIFIED

- Student mapping and real HTTP provisioning were demonstrated.
- Durable worker and bounded retry implementation exist.

## BW-04 Credit purchase and wallet management

Status: VERIFIED

- E2E-02 purchase allocation passed through QualAI v2.
- Original purchase was replayed exactly once.
- E2E-07 duplicate prevention passed by receipt/grant/transaction replay evidence.

## BW-05 Managed AI Tutor interaction

Status: IMPLEMENTED

- Managed QualAI gateway and settlement projection code are implemented.
- Learnova no longer treats billing as always disabled.
- Real HTTP chat is blocked until synthetic guardian consent is created.

## BW-06 Student dashboard and conversation history

Status: IMPLEMENTED

- Dashboard, AI Tutor and credits surfaces exist.
- Owned conversation list/detail APIs and UI state were added.
- Browser acceptance remains pending.

## BW-07 Parent dashboard and authorized funding

Status: NOT_STARTED

## BW-08 Administration and configuration

Status: IN_PROGRESS

- Stable credential and synthetic package configuration exist.
- Product update workflow remains incomplete.

## BW-09 Security, recovery and financial integrity

Status: IN_PROGRESS

- Stable pepper, exactly-once purchase replay and reconciliation evidence are implemented.
- Remaining recovery and cross-tenant scenarios are pending.

## BW-10 Complete MVP acceptance

Status: IN_PROGRESS
