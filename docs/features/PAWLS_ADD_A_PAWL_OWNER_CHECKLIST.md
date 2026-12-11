# Add a Pawl — owner checklist

Decisions only the owner, or a lawyer, can make. Questions D1 to D9 are quoted from the
[legal draft](PAWLS_ADD_A_PAWL_LEGAL_DRAFT.md). Recommendations are suggestions, not legal advice.
Nothing is decided until the owner writes it here. No identity, period or approval has been assumed.

## Legal and product

- [ ] **D1. "Identity of the data controller."** Section 1 says "Pawls (« nous »)".
  *Recommendation:* do not publish the additions until a legal entity exists to name. Only the owner
  can supply it. Decision: ________
- [ ] **D2. "Retention of removed friendships and revoked invitations."** "Choose a period, or confirm
  'until account deletion'; a purge job follows from it."
  *Recommendation:* ask a lawyer what is justified. Note that the removal record is what keeps an old
  QR closed to a removed person, so purging it reopens that door unless the rule changes. Decision: ________
- [ ] **D3. "Analytics consent."** Section 3 promises no analytics today, and consent before any is
  enabled. The funnel events are server-side and do not ask for consent.
  *Recommendation:* launch with PostHog off, and set no key until consent is designed. Decision: ________
- [ ] **D4. "US transfer."** "PostHog's default host is in the US, and Section 7 does not list analytics
  providers."
  *Recommendation:* follows D3. If analytics stay off, nothing to disclose yet. If enabled, compare
  an EU host first and disclose the provider. Decision: ________
- [ ] **D5. "Cookie status."** "Is `pawls_invite` 'strictly necessary'?"
  *Recommendation:* ask a lawyer. Do not rely on Section 4's wording before that. Decision: ________
- [ ] **D6. "Legal basis for friendships and for keeping removal records (contract, legitimate
  interest)."**
  *Recommendation:* ask a lawyer, and give them the facts table in the legal draft. Decision: ________
- [ ] **D7. "Hosting log retention for URLs containing invitation tokens."**
  *Recommendation:* have the retention read from Vercel once access is restored, then decide on
  disclosure or log filtering. Decision: ________
- [ ] **D8. "Audit log entries after account deletion."** Already open as O7 in the hardening handoff.
  *Recommendation:* decide once, for both. Decision: ________
- [ ] **D9. "Photos of people."** "A dog photo on a public link may show a person. Should upload guidance
  mention it?"
  *Recommendation:* yes. A short line at upload is cheap, and the invitation page reaches strangers.
  Decision: ________

Also for a lawyer, unanswered in the draft: Article 13 information for someone who scans but never
registers, and whether a data-protection impact assessment is needed.

## Technical decisions that are yours

- [ ] **T1. Invitation token storage.** Read [the comparison](PAWLS_ADD_A_PAWL_TOKEN_STORAGE.md).
  *Recommendation:* option C, one new secret, same QR experience, before migration 013 ships. Decision: ________
- [ ] **E1. Sending domain.** Public DNS on 2026-11-01 shows no Resend records for `pawls.club` under the
  default names. Which domain sends, and who adds its records? Decision: ________
- [ ] **E2. Existing unverified users.** Setting `RESEND_API_KEY` in production refuses them at login at
  once. Have the count run first (query in the handoff), then decide whether to warn them.
  Nothing bulk-sends by itself. Decision: ________
