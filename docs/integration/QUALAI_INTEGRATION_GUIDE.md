# Learnova / QualAI Integration Guide

## Architecture

Learnova owns:

- Authentication and authorization
- Student, parent and teacher profiles
- AI Tutor prompts and conversation history
- Payment collection and reconciliation

QualAI owns:

- Product and organization identity
- Per-student organization wallets
- Provider credentials and routing
- Credit reservation, settlement and ledger accounting

Learnova must never expose QualAI API keys or maintain an authoritative competing wallet balance.

## Student Provisioning

At activation, Learnova will create or reconcile a QualAI organization with a permanent opaque student external reference. The implementation will use idempotency and a reconciled mapping rather than a new wallet system.
