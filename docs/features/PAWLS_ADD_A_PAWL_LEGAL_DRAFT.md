# Add a Pawl — draft privacy and terms additions

**DRAFT. Not legal advice, not reviewed by a lawyer, not published.** The live pages
`src/routes/privacy.tsx` and `src/routes/terms.tsx` are unchanged. Every statement below
was checked against the code on `feature/add-a-pawl`. Nothing here claims compliance with
a law; the owner or a lawyer must decide that. French text is provided because both pages
are French only.

## Facts the text is based on

| Topic | Actual behaviour | Source |
|---|---|---|
| Invitation record | `pawl_invites`: random token, dog id, owner id, created and revoked dates | migration 013 |
| Friendship record | `pawl_friendships`: both user ids, inviter id, inviter's dog id, invitation id, state, whether the account was new, confirmed/removed dates, who removed, first-message date | migration 013 |
| Pending record | `pawl_pending_invites`: user id, invitation id, new-account flag, dates. Deleted on confirmation; otherwise kept until the account is deleted | migration 013, `pawl-core.ts` |
| Cookie | `pawls_invite`: holds the invitation token, HttpOnly, SameSite=Lax, 7 days, set for visitors who are not signed in | `pawl-core.ts` |
| Public page | Anyone with the link sees dog name, breed and photo. Marked noindex, not listed anywhere in the app | `pawl-pages.ts` |
| Friend visibility | Owner's account name, and the name, breed and photo of their first public dog. No location, email or bio | `pawl-core.ts`, `message-core.ts` |
| Removal | Either side, at any time. Messaging closes unless a match also exists. Row is kept, marked removed | `removeFriendship` |
| Block | Ends the friendship. Unblocking does not restore it | `severFriendship` |
| Revocation | Owner can disable or replace a code. Invalid at once. Hiding the dog pauses it | `revokeInvite`, `rotateInvite` |
| Retention | No automatic purge exists. Removed friendships and revoked invitations stay until an involved account is deleted; revoked invitations also go when the dog is deleted | FK cascades, no purge job |
| Dog deletion | Deletes its invitations. The friendship stays, without the dog link | FK rules |
| Account deletion | Deletes invitations, friendships and pending rows | FK cascades |
| Conversations | Kept but inaccessible after removal, unless a match exists. Deleted with the account | `message-core.ts`, `deletion.ts` |
| Audit log | Friendship confirmed/removed and invitation rotated/revoked are logged with user id and friendship or dog id. Kept per existing policy | `pawl-core.ts`, `docs/auth-deletion-policy.md` |
| Analytics | Four events with only `user_type`. Sent server-side by PostHog once a key exists, default host in the US. Off today | `analytics.ts`, `pawl-core.ts` |
| Hosting logs | The token is in the URL path, so it can appear in hosting access logs. Their retention was not verified | Vercel, not readable from here |

## Proposed privacy policy additions

**Section 2, new item:**

> **Invitations et Pawls :** lorsque vous partagez un QR code ou un lien d'invitation, nous
> conservons un identifiant aléatoire, le chien concerné, votre compte, ainsi que les dates de
> création et de désactivation. Lorsqu'une invitation est confirmée, nous enregistrons la
> relation entre les deux comptes, le compte à l'origine de l'invitation, le chien concerné, si
> le compte vient d'être créé, les dates de confirmation et de retrait, l'auteur du retrait et
> la date du premier message.

**Section 4, addition:**

> Lorsque vous ouvrez une invitation sans être connecté, un cookie `pawls_invite` conserve cette
> invitation pendant 7 jours au maximum, afin de vous y ramener après l'inscription ou la
> connexion. Il est supprimé une fois que vous êtes connecté et revenu sur l'invitation.

**Section 7, addition:**

> Toute personne disposant de votre QR code ou de votre lien d'invitation peut voir le nom, la
> race et la photo du chien concerné, sans compte Pawls. Ces pages ne sont pas destinées à être
> indexées par les moteurs de recherche, mais nous ne pouvons pas empêcher une personne de
> transmettre le lien. Une fois la relation confirmée, l'autre propriétaire voit le nom de votre
> compte ainsi que le nom, la race et la photo de votre premier chien public. Il ne voit pas
> votre adresse e-mail ni votre localisation, sauf si vous avez également un match avec lui.

**Section 8, addition:**

> Vous pouvez désactiver ou remplacer une invitation à tout moment, et retirer un Pawl à tout
> moment. Le retrait ou le blocage met fin à la relation, mais nous en conservons la trace afin
> qu'une ancienne invitation ne puisse pas la rétablir. Ces informations sont supprimées avec
> votre compte ou celui de l'autre propriétaire. **[DURÉE À DÉCIDER, voir D2]** Les invitations
> d'un chien sont supprimées avec son profil. Certaines actions sont consignées dans le journal
> d'audit décrit ci-dessus.

## Proposed terms additions

**Clause 1, addition to the current-state paragraph:**

> **Pawls (Add a Pawl)** permet à deux propriétaires qui se sont rencontrés de rester en contact
> grâce à un QR code ou un lien d'invitation. La relation n'existe qu'après confirmation
> explicite par la personne invitée, et ne constitue ni un match ni une marque d'intérêt pour
> l'élevage.

**Clause 2, addition:**

> Vous êtes responsable du partage de votre QR code et de votre lien d'invitation. Ne les utilisez
> pas pour harceler, démarcher ou tromper d'autres personnes. Si un lien circule au-delà de ce que
> vous souhaitez, désactivez-le ou remplacez-le.

**Clause 4, addition:**

> Bloquer un propriétaire met fin immédiatement à votre relation Pawl et à l'accès à vos
> conversations. Le déblocage ne rétablit pas cette relation : une nouvelle confirmation est
> nécessaire.

**Clause 6:** no change proposed. It already says Pawls does not organise meetings between dogs.
A lawyer should confirm that this covers meetings arranged through "Plan another walk".

Both pages also need their "Dernière mise à jour" date changed when published.

## Owner decisions needed before publishing

| # | Decision | Why it blocks |
|---|---|---|
| D1 | **Identity of the data controller.** Section 1 says "Pawls (« nous »)". No SIREN or legal entity was known as of the last record | The text cannot name a controller that does not exist yet |
| D2 | **Retention of removed friendships and revoked invitations.** The code keeps them indefinitely. Choose a period, or confirm "until account deletion"; a purge job follows from it | The draft has a placeholder, and open-ended retention must be justified |
| D3 | **Analytics consent.** Section 3 promises no analytics today, and consent before any is enabled. The funnel events are server-side and do not ask for consent. **Do not set a PostHog key until this is resolved** | Enabling the key would contradict the published policy |
| D4 | **US transfer.** PostHog's default host is in the US, and Section 7 does not list analytics providers | Needs a region choice and a provider disclosure |
| D5 | **Cookie status.** Is `pawls_invite` "strictly necessary"? It serves a flow the visitor started, but it is not needed for the session. Needs a legal view before relying on Section 4's existing wording | Determines whether a consent notice applies |
| D6 | **Legal basis** for friendships and for keeping removal records (contract, legitimate interest) | Section 5 is generic |
| D7 | **Hosting log retention** for URLs containing invitation tokens | Could not be verified; may need a disclosure or log filtering |
| D8 | **Audit log** entries after account deletion: already an open retention question (O7 in the hardening handoff) | Same decision applies here |
| D9 | **Photos of people.** A dog photo on a public link may show a person. Should upload guidance mention it? | Public reach is new for these photos |

Article 13 information for someone who scans a code but never registers, and whether a
data-protection impact assessment is needed, are also questions for a lawyer. This draft does
not answer them.
