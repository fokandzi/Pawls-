import { AppHeader, AppFooter } from "../lib/app-header";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { seoHead } from "../lib/seo";
import { t, normalizeLang, DEFAULT_LANG, type Lang } from "../lib/i18n";

type Invite = { url: string; qrSvg: string; dogName: string };
type Status = "loading" | "loggedOut" | "ready" | "revoked" | "hidden" | "unverified" | "notFound" | "error";

export const Route = createFileRoute("/my-qr")({
  head: () =>
    seoHead({
      title: t("pawl.qr.title", DEFAULT_LANG),
      description: t("pawl.qr.sub", DEFAULT_LANG),
      path: "/my-qr",
      noIndex: true,
    }),
  validateSearch: (search: Record<string, unknown>) => ({ dog: Number(search.dog) || 0 }),
  component: MyQrPage,
});

const ERROR_STATUS: Record<string, Status> = {
  DOG_HIDDEN: "hidden",
  EMAIL_UNVERIFIED: "unverified",
  DOG_NOT_FOUND: "notFound",
};
const ERROR_KEY: Partial<Record<Status, string>> = {
  hidden: "pawl.qr.hidden",
  unverified: "pawl.qr.unverified",
  notFound: "pawl.qr.notFound",
  error: "match.error",
};

async function post(path: string, dogId: number) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dogId }),
  });
  return { status: res.status, data: await res.json() };
}

function MyQrPage() {
  const { dog: dogId } = Route.useSearch();
  const [lang, setLang] = useState<Lang>("fr");
  const [status, setStatus] = useState<Status>("loading");
  const [invite, setInvite] = useState<Invite | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const L = lang;

  async function request(path: string) {
    setBusy(true);
    try {
      const { status: code, data } = await post(path, dogId);
      if (code === 401) return setStatus("loggedOut");
      if (!data.ok) return setStatus(ERROR_STATUS[data.error] ?? "error");
      if (path.endsWith("/revoke")) {
        setInvite(null);
        return setStatus("revoked");
      }
      setInvite(data);
      setCopied(false);
      setStatus("ready");
    } catch {
      setStatus("error");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/match/mine", { headers: { accept: "application/json" } });
        const mine = await res.json();
        if (!mine.user) return setStatus("loggedOut");
        setLang(normalizeLang(mine.user.lang));
        await request("/api/pawl/invite");
      } catch {
        setStatus("error");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dogId]);

  async function share() {
    if (!invite) return;
    if (navigator.share) {
      await navigator.share({ url: invite.url }).catch(() => {});
      return;
    }
    await navigator.clipboard.writeText(invite.url);
    setCopied(true);
  }

  const errorKey = ERROR_KEY[status];
  return (
    <>
      <AppHeader active="match" />
      <section className="flex-1 bg-gradient-to-b from-[var(--pawls-cream-50)] to-white px-6 py-10">
        <div className="mx-auto max-w-md text-center">
          {status === "loading" && (
            <div className="flex justify-center py-12">
              <div className="h-10 w-10 animate-spin rounded-full border-4 border-[var(--pawls-cream-200)] border-t-[var(--pawls-terracotta-500)]" />
            </div>
          )}
          {status === "loggedOut" && (
            <div className="rounded-2xl border border-[var(--pawls-cream-200)] bg-white px-6 py-12">
              <h1 className="text-xl font-bold text-gray-900">{t("match.loggedOutTitle", L)}</h1>
              <Link to="/login" className="mt-4 inline-flex rounded-full bg-[var(--pawls-terracotta-500)] px-6 py-2.5 text-sm font-semibold text-white">{t("match.logIn", L)}</Link>
            </div>
          )}
          {errorKey && (
            <div className="rounded-2xl border border-[var(--pawls-cream-200)] bg-white px-6 py-12">
              <p className="text-base font-semibold text-gray-900">{t(errorKey, L)}</p>
            </div>
          )}
          {status === "revoked" && (
            <div className="rounded-2xl border border-[var(--pawls-cream-200)] bg-white px-6 py-10">
              <p className="text-base font-semibold text-gray-900">{t("pawl.qr.revoked", L)}</p>
              <button type="button" disabled={busy} onClick={() => request("/api/pawl/invite")} className="mt-5 rounded-full bg-[var(--pawls-terracotta-500)] px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{t("pawl.qr.create", L)}</button>
            </div>
          )}
          {status === "ready" && invite && (
            <>
              <h1 className="text-2xl font-extrabold tracking-tight text-gray-900">{t("pawl.qr.heading", L).replace("{name}", invite.dogName)}</h1>
              <p className="mt-2 text-sm text-gray-600">{t("pawl.qr.sub", L)}</p>
              <img
                src={`data:image/svg+xml;utf8,${encodeURIComponent(invite.qrSvg)}`}
                alt={t("pawl.qr.title", L)}
                className="mx-auto mt-6 w-full max-w-72 rounded-2xl border border-[var(--pawls-cream-200)] bg-white p-2 shadow-sm"
              />
              <input
                readOnly
                aria-label={t("pawl.qr.share", L)}
                value={invite.url}
                onFocus={(e) => e.target.select()}
                className="mt-5 w-full rounded-full border border-[var(--pawls-cream-200)] bg-white px-4 py-2 text-center text-xs text-gray-600"
              />
              <button type="button" onClick={share} className="mt-3 w-full rounded-full bg-[var(--pawls-terracotta-500)] px-6 py-3 text-sm font-semibold text-white">
                {copied ? t("pawl.qr.copied", L) : t("pawl.qr.share", L)}
              </button>
              <div className="mt-8 border-t border-[var(--pawls-cream-200)] pt-5">
                <button type="button" disabled={busy} onClick={() => request("/api/pawl/invite/rotate")} className="text-sm font-semibold text-[var(--pawls-terracotta-500)] underline disabled:opacity-50">{t("pawl.qr.rotate", L)}</button>
                <p className="mt-1 text-xs text-gray-500">{t("pawl.qr.rotateNote", L)}</p>
                <button type="button" disabled={busy} onClick={() => request("/api/pawl/invite/revoke")} className="mt-4 text-sm font-medium text-gray-500 underline disabled:opacity-50">{t("pawl.qr.revoke", L)}</button>
              </div>
            </>
          )}
          <div className="mt-8">
            <Link to="/match/my-dogs" className="text-sm font-medium text-[var(--pawls-terracotta-500)]">{t("mydogs.back", L)}</Link>
          </div>
        </div>
      </section>
      <AppFooter />
    </>
  );
}
