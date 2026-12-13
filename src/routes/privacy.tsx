import { AppHeader, AppFooter } from "../lib/app-header";
import { createFileRoute, Link } from "@tanstack/react-router";
import { seoHead } from "../lib/seo";
import { MIN_AGE_YEARS } from "../lib/auth/min-age";

export const Route = createFileRoute("/privacy")({
  head: () =>
    seoHead({
      title: "Politique de confidentialité — Pawls",
      description:
        "La politique de confidentialité de Pawls décrit les données réellement traitées aujourd'hui : comptes, profils de chiens, interactions, signalements et audit.",
      path: "/privacy",
    }),
  component: PrivacyPage,
});

function Section({ n, title, children }: { n: string; title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-xl font-bold text-[var(--pawls-terracotta-500)]">
        {n}. {title}
      </h2>
      <div className="mt-3 space-y-3 leading-relaxed text-gray-700">{children}</div>
    </section>
  );
}

function PrivacyPage() {
  return (
    <div className="flex min-h-dvh flex-col">
      <AppHeader active="privacy" />
      <main className="flex-1 bg-gradient-to-b from-[var(--pawls-cream-50)] to-white px-6 py-16">
        <article className="prose prose-amber mx-auto max-w-3xl rounded-2xl bg-white p-8 shadow-sm sm:p-12">
          <h1>Politique de confidentialité</h1>
          <p className="text-sm text-gray-500">
            Dernière mise à jour : le 12 décembre 2026. Cette politique décrit les données réellement traitées par Pawls aujourd'hui,
            sans exagération.
          </p>

          <div className="mt-8 space-y-10">
            <Section n="1" title="Responsable du traitement">
              <p>
                Le responsable du traitement est l'éditeur indiqué dans les{" "}
                <Link to="/mentions-legales" className="text-[var(--pawls-terracotta-500)] underline">
                  mentions légales
                </Link>
                . Pawls exploite la plateforme accessible à l'adresse{" "}
                <a href="https://pawls.club" className="text-[var(--pawls-terracotta-500)] underline">
                  pawls.club
                </a>
                . Cette politique explique quelles données personnelles sont traitées lorsque vous utilisez Pawls, et comment elles le
                sont. Nous traitons vos données conformément au règlement général sur la protection des données (RGPD) et à la
                législation française. Pour toute question ou pour exercer vos droits :{" "}
                <a href="mailto:pawlsclub88@gmail.com" className="text-[var(--pawls-terracotta-500)] underline">
                  pawlsclub88@gmail.com
                </a>
                .
              </p>
            </Section>

            <Section n="2" title="Données que nous traitons aujourd'hui">
              <p>Voici, de manière factuelle, les catégories de données actuellement traitées par le produit :</p>
              <ul className="mt-2 list-disc space-y-1 pl-6">
                <li>
                  <strong>Informations de compte :</strong> lors de l'inscription, nous collectons votre adresse e-mail, votre nom et un
                  mot de passe (stocké de manière sécurisée). L'adresse e-mail fait l'objet d'une vérification.
                </li>
                <li>
                  <strong>Profil de votre chien :</strong> nom, race, âge, taille, caractère, niveau d'énergie et d'autres
                  caractéristiques que vous choisissez d'indiquer, ainsi que les photos que vous téléversez.
                </li>
                <li>
                  <strong>Activité dans l'application :</strong> vos interactions avec le service, notamment les profils que vous
                  consultez, vos choix de matching, vos matchs et vos messages échangés avec d'autres propriétaires.
                </li>
                <li>
                  <strong>Signalements et modération :</strong> si vous signalez un contenu ou un utilisateur, nous conservons le
                  signalement et les échanges associés, ainsi que les décisions de modération, dans un journal d'audit à écriture
                  uniquement.
                </li>
              </ul>
              <p className="mt-3">
                Nous ne collectons pas aujourd'hui de données de paiement : aucune réservation payante ni abonnement n'est actuellement
                proposé, et nous ne stockons pas d'informations bancaires.
              </p>
            </Section>

            <Section n="3" title="Prestataires techniques (sous-traitants)">
              <p>Les prestataires suivants traitent des données pour notre compte, dans la limite de ce qui est nécessaire au service :</p>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-[var(--pawls-cream-200)] text-left">
                      <th className="py-2 pr-4 font-bold">Prestataire</th>
                      <th className="py-2 pr-4 font-bold">Rôle</th>
                      <th className="py-2 font-bold">Localisation des données</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b border-[var(--pawls-cream-100)] align-top">
                      <td className="py-2 pr-4">Vercel Inc.</td>
                      <td className="py-2 pr-4">Hébergement et exécution du site</td>
                      <td className="py-2">
                        États-Unis (transferts encadrés par le Data Privacy Framework UE–États-Unis et/ou des clauses contractuelles
                        types)
                      </td>
                    </tr>
                    <tr className="border-b border-[var(--pawls-cream-100)] align-top">
                      <td className="py-2 pr-4">Neon</td>
                      <td className="py-2 pr-4">Base de données</td>
                      <td className="py-2">Royaume-Uni (Londres) — pays bénéficiant d'une décision d'adéquation</td>
                    </tr>
                    <tr className="border-b border-[var(--pawls-cream-100)] align-top">
                      <td className="py-2 pr-4">Resend</td>
                      <td className="py-2 pr-4">Envoi des e-mails de vérification et de réinitialisation</td>
                      <td className="py-2">Union européenne</td>
                    </tr>
                    <tr className="align-top">
                      <td className="py-2 pr-4">UploadThing</td>
                      <td className="py-2 pr-4">Stockage des photos de chiens</td>
                      <td className="py-2">États-Unis</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </Section>

            <Section n="4" title="Analytics : état actuel">
              <p>
                <strong>Aucune mesure d'audience (analytics) n'est actuellement active sur Pawls.</strong> Nous n'utilisons pas encore
                d'outil d'analyse, et aucune donnée d'usage n'est envoyée à un prestataire d'analyse. Si nous activons un jour un outil
                d'analyse, celui-ci sera soumis à votre consentement préalable (conformément à la réglementation française et
                européenne) et uniquement à des fins d'amélioration du service. Vous pourrez alors refuser ou retirer votre consentement.
              </p>
            </Section>

            <Section n="5" title="Cookies et technologies similaires">
              <p>
                Pawls n'utilise pas de cookies publicitaires ni de traceurs tiers à des fins de profilage. Nous pouvons utiliser des
                cookies strictement nécessaires au bon fonctionnement du service (par exemple pour maintenir votre session de
                connexion). Aucun suivi publicitaire n'est pratiqué.
              </p>
            </Section>

            <Section n="6" title="Base légale du traitement">
              <p>
                Nous traitons vos données pour exécuter le contrat qui nous lie (fournir le service), pour satisfaire nos obligations
                légales (notamment en matière de données), pour notre intérêt légitime à sécuriser la plateforme et à prévenir les abus,
                et, le cas échéant, sur la base de votre consentement (par exemple pour d'éventuelles mesures d'analyse).
              </p>
            </Section>

            <Section n="7" title="Sécurité">
              <p>
                Les mots de passe sont hachés et ne sont jamais stockés en clair. Les accès à vos données sont protégés par des sessions
                authentifiées, et les actions sensibles sont consignées dans un journal d'audit. Nous mettons en œuvre des mesures
                techniques et organisationnelles raisonnables pour protéger vos données.
              </p>
            </Section>

            <Section n="8" title="Partage des données">
              <p>
                Nous ne revendons pas vos données. Vos informations de profil de chien sont visibles par les autres membres dans le cadre
                de Match, et les messages ne sont visibles que par les participants à la conversation. Nous pouvons partager des données
                avec nos prestataires techniques (voir la section 3) strictement dans la mesure nécessaire à la fourniture du service, et
                avec les autorités compétentes lorsque la loi nous y oblige.
              </p>
            </Section>

            <Section n="9" title="Durées de conservation">
              <p>
                <strong>Compte et profils :</strong> jusqu'à la suppression du compte. Vous pouvez supprimer votre compte à tout moment
                depuis les Réglages.
              </p>
              <p>
                <strong>Journal des e-mails envoyés :</strong> 30 jours (les liens qu'il contient sont masqués).
              </p>
              <p>
                <strong>Jetons de vérification et de réinitialisation :</strong> supprimés après usage ou à leur expiration.
              </p>
              <p>
                <strong>Journal de modération :</strong> conservé pour la sécurité de la communauté et la défense de nos droits.
              </p>
            </Section>

            <Section n="10" title="Vos droits">
              <p>
                Vous disposez des droits d'accès, de rectification, d'effacement, de limitation, d'opposition et de portabilité, ainsi que
                du droit de retirer un consentement donné. Vous pouvez supprimer votre compte à tout moment depuis les Réglages ; pour
                les autres demandes, écrivez à{" "}
                <a href="mailto:pawlsclub88@gmail.com" className="text-[var(--pawls-terracotta-500)] underline">
                  pawlsclub88@gmail.com
                </a>{" "}
                (réponse sous un mois). Vous pouvez introduire une réclamation auprès de la CNIL (
                <a href="https://www.cnil.fr" className="text-[var(--pawls-terracotta-500)] underline">
                  www.cnil.fr
                </a>
                ).
              </p>
            </Section>

            <Section n="11" title="Âge minimum">
              <p>Pawls est réservé aux personnes majeures ({MIN_AGE_YEARS} ans et plus).</p>
            </Section>
          </div>
        </article>
      </main>
      <AppFooter />
    </div>
  );
}
