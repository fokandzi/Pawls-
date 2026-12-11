# Add a Pawl

**LOCKED — owner-approved product requirement; implementation in progress.**

Feature lock: 31 October 2026. Engineering status and how to run it:
[CTO handoff](PAWLS_ADD_A_PAWL_CTO_HANDOFF.md).

## Product decision

Pawls must support two ways to connect:

1. Discover dogs through existing in-app swiping.
2. Meet dogs in real life, then connect their owners through a personal QR code.

Example: two dogs enjoy playing together at a park. An existing Pawls user shows
their QR code. The other owner scans it and either connects an existing account or
quickly joins Pawls, with the inviting owner becoming their first Pawls friend
after confirmation.

## V1 user experience

1. Each dog profile offers "Show my QR code", plus a shareable invitation link.
2. Scanning opens a mobile-friendly page displaying the inviting dog and a welcoming
   message, for example: "You met [dog's name]! Stay connected for your next walk."
3. Existing users sign in if necessary and explicitly confirm "Add a Pawl".
4. New users complete quick email registration using the existing authentication
   system, including its email-verification requirements.
5. Preserve the original invitation through signup, verification, redirects and
   login. Return directly to that connection, not a generic dashboard.
6. After confirmation, show the friendship success state. For a new account, this is
   their first Pawl.
7. Offer "Send a message" and "Plan another walk". Reuse existing messaging; the walk
   action can open a conversation prompt rather than requiring a new scheduling
   system.
8. Ask for only essential registration information. Allow dog-profile completion
   afterward without losing the invitation.

## Relationship and privacy requirements

- Friendship is separate from swipe matches and breeding interest.
- The inviting owner initiates by sharing the QR; the recipient must explicitly
  confirm. A scan or page visit never creates a friendship.
- Show only deliberately public dog information. Never expose emails, precise
  locations, private owner details or authentication secrets.
- Reuse block/report controls. Blocked relationships must not be created or used to
  bypass messaging restrictions.
- Prevent self-connections and duplicate friendships, including concurrent requests
  and repeat scans.
- Support removing friendships and revoking/rotating invitation links.
- Validate invitation targets and return paths server-side. Avoid open redirects and
  predictable tokens.
- Authentication and authorization must be enforced server-side, with the existing
  database access controls.
- Keep Pawls Rescue separate. Do not modify its dogs-only, Paris/Île-de-France scope
  or make SPA affiliation claims.

## Implementation scope

The smallest complete vertical slice:

- Persistent friendship/invitation model using existing conventions.
- Necessary migration files.
- Authorized invitation creation and revocation.
- QR display and share link.
- Public invitation landing page.
- Existing-user and new-user flows with invitation continuity.
- Explicit confirmation, friendship list/success state, and messaging entry.
- Clear invalid, revoked, already-connected, blocked and unauthenticated states.
- Mobile-friendly styling consistent with Pawls, with appropriate French/English
  localization.

Use existing dependencies where practical. Do not introduce paid infrastructure.

## Analytics

Track the funnel with the existing analytics system: scan → signup → confirmed
friendship → first message. Distinguish new and existing users. Do not add precise
encounter-location tracking or leak invitation tokens into analytics.

| Step | Event | `user_type` |
|---|---|---|
| Scan | `pawl_scan` | `anonymous`, `signed_in` |
| Signup | `pawl_signup` | `new` |
| Confirmed friendship | `pawl_friendship_confirmed` | `new`, `existing` |
| First message | `pawl_first_message` | `new`, `existing` |

## Product behaviour decided during implementation

These follow from the requirements above; the owner can change any of them.

- **One reusable QR per dog**, valid until rotated or revoked, so it works for
  several owners at the same park. It has no expiry date.
- **Friendship links owners, not dogs.** A new user confirms before creating a dog
  profile; the "Add my dog" link follows the success state.
- **Blocked, hidden or otherwise refused invitations show one neutral message.**
  The visitor is never told that they were blocked.
- **Being removed by the inviter closes the old QR for that person.** Only a new QR
  from the inviter reopens it. Someone who removed the friendship themselves can
  rescan.
- **A block ends the friendship at once.** Unblocking restores neither the friendship
  nor messaging; a fresh, explicit connection is needed. The blocked person cannot reuse
  the blocker's old QR.
- **Friends do not see each other's location**, and a hidden dog stays hidden from them.
  Both remain visible only as they already were for matches.
- **French copy uses "vous"**, the app's existing convention.
- **Hiding a dog pauses its invitation** until the profile is public again.
- **Both owners need a verified email** to create or confirm an invitation, the same
  rule discovery and messaging already apply.
