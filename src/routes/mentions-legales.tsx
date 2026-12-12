import { AppHeader, AppFooter } from "../lib/app-header";
import { createFileRoute, Link } from "@tanstack/react-router";
import { seoHead } from "../lib/seo";

export const Route = createFileRoute("/mentions-legales")({
  head: () =>
    seoHead({
      title: "Mentions légales — Pawls",
      description:
        "Mentions légales de pawls.club : éditeur, directeur de la publication, hébergement et propriété intellectuelle.",
      path: "/mentions-legales",
    }),
  component: MentionsLegalesPage,
});

function Bloc({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-xl font-bold text-[var(--pawls-terracotta-500)]">{title}</h2>
      <div className="mt-3 space-y-3 leading-relaxed text-gray-700">{children}</div>
    </section>
  );
}

function MentionsLegalesPage() {
  return (
    <div className="flex min-h-dvh flex-col">
      <AppHeader active="mentions-legales" />
      <main className="flex-1 bg-gradient-to-b from-[var(--pawls-cream-50)] to-white px-6 py-16">
        <article className="prose prose-amber mx-auto max-w-3xl rounded-2xl bg-white p-8 shadow-sm sm:p-12">
          <h1>Mentions légales</h1>
          <p className="text-sm text-gray-500">
            Dernière mise à jour : le 12 décembre 2026. Informations publiées en application de l'article 6 III de la loi pour la
            confiance dans l'économie numérique (LCEN).
          </p>

          <div className="mt-8 space-y-10">
            <Bloc title="Éditeur du site">
              <p>
                Le site <a href="https://pawls.club" className="text-[var(--pawls-terracotta-500)] underline">pawls.club</a> est édité par
                M. Franck Alex Martinien OKANDZI OKEMBA, personne physique, 75 rue Rouget de l'Isle, 93160 Noisy-le-Grand, France.
              </p>
              <p>
                Téléphone : <a href="tel:+33758947349" className="text-[var(--pawls-terracotta-500)] underline">07 58 94 73 49</a>
                <br />
                E-mail :{" "}
                <a href="mailto:pawlsclub88@gmail.com" className="text-[var(--pawls-terracotta-500)] underline">
                  pawlsclub88@gmail.com
                </a>
              </p>
              <p>Pawls est une marque de la maison Montevere Group.</p>
            </Bloc>

            <Bloc title="Directeur de la publication">
              <p>M. Franck Alex Martinien OKANDZI OKEMBA.</p>
            </Bloc>

            <Bloc title="Hébergement">
              <p>
                Vercel Inc., 440 N Barranca Avenue #4133, Covina, CA 91723, États-Unis —{" "}
                <a href="https://vercel.com" className="text-[var(--pawls-terracotta-500)] underline">
                  vercel.com
                </a>
                <br />
                Téléphone :{" "}
                <a href="tel:+19513836898" className="text-[var(--pawls-terracotta-500)] underline">
                  +1 951-383-6898
                </a>
              </p>
              <p>Base de données : Neon, centre de données AWS de Londres (Royaume-Uni).</p>
            </Bloc>

            <Bloc title="Propriété intellectuelle">
              <p>
                La marque Pawls, les textes, visuels et le logiciel du site sont protégés. Toute reproduction sans autorisation est
                interdite.
              </p>
            </Bloc>

            <Bloc title="Données personnelles">
              <p>
                Voir la{" "}
                <Link to="/privacy" className="text-[var(--pawls-terracotta-500)] underline">
                  politique de confidentialité
                </Link>
                . Contact et exercice de vos droits :{" "}
                <a href="mailto:pawlsclub88@gmail.com" className="text-[var(--pawls-terracotta-500)] underline">
                  pawlsclub88@gmail.com
                </a>
                .
              </p>
            </Bloc>
          </div>
        </article>
      </main>
      <AppFooter />
    </div>
  );
}
