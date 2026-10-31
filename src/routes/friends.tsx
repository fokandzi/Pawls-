import { AppHeader, AppFooter } from "../lib/app-header";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { seoHead } from "../lib/seo";
import { t, normalizeLang, DEFAULT_LANG, type Lang } from "../lib/i18n";
import { DogPhoto } from "../lib/dog-photo-ui";
import { ReportModal, safetyPost } from "../lib/safety-ui";

type Friend = {
  friendship_id: number;
  other_user_id: number;
  owner_name: string | null;
  dog_name: string | null;
  breed: string | null;
  photo_url: string | null;
};

export const Route = createFileRoute("/friends")({
  head: () =>
    seoHead({
      title: t("pawl.friends.title", DEFAULT_LANG),
      description: t("pawl.friends.sub", DEFAULT_LANG),
      path: "/friends",
      noIndex: true,
    }),
  component: FriendsPage,
});

function FriendsPage() {
  const [lang, setLang] = useState<Lang>("fr");
  const [status, setStatus] = useState<"loading" | "loggedOut" | "ready" | "error">("loading");
  const [friends, setFriends] = useState<Friend[]>([]);
  const [blocked, setBlocked] = useState<{ other_user_id: number; name: string | null }[]>([]);
  const [reporting, setReporting] = useState<Friend | null>(null);
  const L = lang;

  const load = useCallback(async () => {
    try {
      const mine = await (await fetch("/api/match/mine", { headers: { accept: "application/json" } })).json();
      if (!mine.user) return setStatus("loggedOut");
      setLang(normalizeLang(mine.user.lang));
      const res = await fetch("/api/pawl/friends", { headers: { accept: "application/json" } });
      if (!res.ok) return setStatus("error");
      const data = await res.json();
      setFriends(data.friends);
      setBlocked(data.blocked);
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (path: string, body: Record<string, unknown>) => {
    await safetyPost(path, body);
    await load();
  };

  return (
    <>
      <AppHeader active="/friends" />
      <section className="flex-1 bg-gradient-to-b from-[var(--pawls-cream-50)] to-white px-6 py-12">
        <div className="mx-auto max-w-2xl">
          <div className="mb-8 text-center">
            <h1 className="text-3xl font-extrabold tracking-tight text-gray-900">{t("pawl.friends.title", L)}</h1>
            <p className="mt-2 text-gray-600">{t("pawl.friends.sub", L)}</p>
            {status === "ready" && (
              <Link to="/match/my-dogs" className="mt-4 inline-flex rounded-full border border-[var(--pawls-terracotta-500)] px-5 py-2 text-sm font-semibold text-[var(--pawls-terracotta-500)]">{t("pawl.friends.myDogs", L)}</Link>
            )}
          </div>

          {status === "loading" && (
            <div className="flex justify-center py-12">
              <div className="h-10 w-10 animate-spin rounded-full border-4 border-[var(--pawls-cream-200)] border-t-[var(--pawls-terracotta-500)]" />
            </div>
          )}
          {status === "loggedOut" && (
            <div className="rounded-2xl border border-[var(--pawls-cream-200)] bg-white px-6 py-12 text-center">
              <h2 className="text-xl font-bold text-gray-900">{t("match.loggedOutTitle", L)}</h2>
              <Link to="/login" className="mt-4 inline-flex rounded-full bg-[var(--pawls-terracotta-500)] px-6 py-2.5 text-sm font-semibold text-white">{t("match.logIn", L)}</Link>
            </div>
          )}
          {status === "error" && (
            <div className="rounded-2xl border border-[var(--pawls-cream-200)] bg-white px-6 py-12 text-center">
              <h2 className="text-xl font-bold text-gray-900">{t("match.error", L)}</h2>
            </div>
          )}
          {status === "ready" && friends.length === 0 && (
            <div className="rounded-2xl border border-[var(--pawls-cream-200)] bg-white px-6 py-12 text-center">
              <h2 className="text-xl font-bold text-gray-900">{t("pawl.friends.emptyTitle", L)}</h2>
              <p className="mt-2 text-sm text-gray-600">{t("pawl.friends.emptyBody", L)}</p>
            </div>
          )}
          {status === "ready" && friends.length > 0 && (
            <div className="space-y-4">
              {friends.map((friend) => (
                <FriendCard
                  key={friend.friendship_id}
                  friend={friend}
                  lang={L}
                  onRemove={() => act("/api/pawl/friends/remove", { friendshipId: friend.friendship_id })}
                  onBlock={() => act("/api/safety/block", { userId: friend.other_user_id })}
                  onReport={() => setReporting(friend)}
                />
              ))}
            </div>
          )}
          {status === "ready" && blocked.length > 0 && (
            <div className="mt-10">
              <h2 className="text-sm font-semibold text-gray-600">{t("pawl.friends.blockedTitle", L)}</h2>
              <p className="mt-1 text-xs text-gray-500">{t("pawl.friends.blockedNote", L)}</p>
              <ul className="mt-3 space-y-2">
                {blocked.map((b) => (
                  <li key={b.other_user_id} className="flex items-center justify-between rounded-xl border border-[var(--pawls-cream-100)] bg-white px-4 py-2 text-sm text-gray-800">
                    <span className="truncate">{b.name ?? "—"}</span>
                    <button type="button" onClick={() => act("/api/safety/unblock", { userId: b.other_user_id })} className="text-xs font-medium text-gray-500 underline">{t("pawl.friends.unblock", L)}</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>
      <AppFooter />
      {reporting && (
        <ReportModal
          lang={L}
          targetType="user"
          targetId={reporting.other_user_id}
          targetName={reporting.dog_name ?? reporting.owner_name}
          onClose={() => setReporting(null)}
        />
      )}
    </>
  );
}

function FriendCard({ friend, lang: L, onRemove, onBlock, onReport }: {
  friend: Friend;
  lang: Lang;
  onRemove: () => void;
  onBlock: () => void;
  onReport: () => void;
}) {
  const [confirming, setConfirming] = useState<"remove" | "block" | null>(null);
  const name = friend.dog_name ?? friend.owner_name ?? "—";
  const secondary = "text-xs font-medium text-gray-500 underline";
  return (
    <div className="rounded-2xl border border-[var(--pawls-cream-100)] bg-white p-5 shadow-sm">
      <div className="flex items-center gap-4">
        <div className="h-16 w-16 flex-shrink-0 overflow-hidden rounded-xl bg-[var(--pawls-cream-50)]">
          <DogPhoto src={friend.photo_url} alt={name} glyphClassName="h-8 w-8 opacity-50" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-lg font-bold text-gray-900">{name}</h3>
          <p className="truncate text-sm text-gray-500">{friend.dog_name ? friend.owner_name : friend.breed}</p>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <form method="POST" action="/api/pawl/conversation">
          <input type="hidden" name="otherUserId" value={friend.other_user_id} />
          <button type="submit" className="w-full rounded-full bg-[var(--pawls-terracotta-500)] px-4 py-2 text-sm font-semibold text-white">{t("pawl.sendMessage", L)}</button>
        </form>
        <form method="POST" action="/api/pawl/conversation">
          <input type="hidden" name="otherUserId" value={friend.other_user_id} />
          <input type="hidden" name="draft" value="walk" />
          <button type="submit" className="w-full rounded-full border border-[var(--pawls-cream-200)] px-4 py-2 text-sm font-semibold text-gray-800">{t("pawl.planWalk", L)}</button>
        </form>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
        {confirming ? (
          <>
            <span className="text-xs text-gray-600">{confirming === "remove" ? t("pawl.friends.confirmRemove", L) : t("safety.blockConfirm", L).replace("{name}", name)}</span>
            <button type="button" onClick={confirming === "remove" ? onRemove : onBlock} className="text-xs font-semibold text-red-600 underline">{confirming === "remove" ? t("pawl.friends.remove", L) : t("pawl.friends.block", L)}</button>
            <button type="button" onClick={() => setConfirming(null)} className={secondary}>{t("pawl.friends.cancel", L)}</button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => setConfirming("remove")} className={secondary}>{t("pawl.friends.remove", L)}</button>
            <button type="button" onClick={onReport} className={secondary}>{t("pawl.friends.report", L)}</button>
            <button type="button" onClick={() => setConfirming("block")} className={secondary}>{t("pawl.friends.block", L)}</button>
          </>
        )}
      </div>
    </div>
  );
}
