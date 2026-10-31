/**
 * Add a Pawl — the invitation page, rendered before SSR like the auth pages.
 * It opens from a phone camera, so it has to work at once on any browser, with
 * no hydration: every action is a link or a plain form.
 *
 * `Referrer-Policy: same-origin` keeps the tokenised URL from leaking to any
 * other site. It must not be `no-referrer`: browsers then send `Origin: null` on
 * this page's form POSTs and the CSRF check refuses them. The photo <img> has its
 * own no-referrer attribute.
 */
import { t, type Lang } from "./i18n";
import { escapeHtml, fill, pageShell } from "./auth/pages";
import type { PublicInvite } from "./pawl-core";

export type PawlPageState =
  | { kind: "invalid" | "revoked" | "unavailable" | "self" }
  | { kind: "anonymous" | "ready"; dog: PublicInvite }
  | { kind: "verify"; dog: PublicInvite; email: string }
  | { kind: "connected"; dog: PublicInvite; otherUserId: number; justAdded: boolean; firstPawl: boolean };

const BRAND = "#C95D43";
const BUTTON = `font:inherit;font-weight:600;display:block;box-sizing:border-box;width:100%;border:0;border-radius:999px;background:${BRAND};color:#fff;font-size:16px;padding:14px 20px;cursor:pointer;text-align:center;text-decoration:none;margin-top:12px`;
const BUTTON_ALT = `font:inherit;font-weight:600;display:block;box-sizing:border-box;width:100%;border:1px solid #e6dccd;border-radius:999px;background:#fff;color:#2f2a25;font-size:16px;padding:13px 20px;cursor:pointer;text-align:center;text-decoration:none;margin-top:12px`;
const TEXT = "margin:0;font-size:15px;line-height:1.6;color:#5b5249";
const SMALL = "margin:18px 0 0;font-size:14px;text-align:center";
const LINK = `color:${BRAND};font-weight:600;text-decoration:underline`;

function dogCard(dog: PublicInvite): string {
  const photo = dog.photoUrl
    ? `<img src="${escapeHtml(dog.photoUrl)}" alt="${escapeHtml(dog.dogName)}" referrerpolicy="no-referrer" style="width:112px;height:112px;object-fit:cover;border-radius:50%;display:block;margin:0 auto">`
    : `<div style="width:112px;height:112px;border-radius:50%;background:#faf6ef;font-size:52px;line-height:112px;text-align:center;margin:0 auto">🐶</div>`;
  const breed = dog.breed
    ? `<p style="margin:4px 0 0;font-size:14px;color:#7a7168">${escapeHtml(dog.breed)}</p>`
    : "";
  return `<div style="text-align:center;margin:4px 0 18px">${photo}<p style="margin:12px 0 0;font-size:20px;font-weight:800;color:#2f2a25">${escapeHtml(dog.dogName)}</p>${breed}</div>`;
}

const button = (href: string, label: string, alt = false) =>
  `<a href="${escapeHtml(href)}" style="${alt ? BUTTON_ALT : BUTTON}">${escapeHtml(label)}</a>`;

function postButton(action: string, label: string, fields: Record<string, string> = {}, alt = false): string {
  const hidden = Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join("");
  return `<form method="POST" action="${escapeHtml(action)}" style="margin:0">${hidden}<button type="submit" style="${alt ? BUTTON_ALT : BUTTON}">${escapeHtml(label)}</button></form>`;
}

function body(lang: Lang, token: string, state: PawlPageState): { title: string; inner: string } {
  const text = (key: string, args?: Record<string, string>) => fill(t(key, lang), args);
  const paragraph = (key: string, args?: Record<string, string>) =>
    `<p style="${TEXT}">${escapeHtml(text(key, args))}</p>`;

  switch (state.kind) {
    case "invalid":
    case "revoked":
    case "unavailable":
      return {
        title: text(`pawl.${state.kind}.title`),
        inner: paragraph(`pawl.${state.kind}.body`) + button("/", text("pawl.discover"), true),
      };
    case "self":
      return {
        title: text("pawl.self.title"),
        inner: paragraph("pawl.self.body") + button("/friends", text("pawl.seeFriends")),
      };
    case "anonymous":
      return {
        title: text("pawl.met", { name: state.dog.dogName }),
        inner:
          dogCard(state.dog) +
          paragraph("pawl.welcome") +
          button("/register?pawl=1", text("pawl.join")) +
          button("/login?pawl=1", text("pawl.haveAccount"), true),
      };
    case "ready":
      return {
        title: text("pawl.met", { name: state.dog.dogName }),
        inner:
          dogCard(state.dog) +
          paragraph("pawl.welcome") +
          postButton(`/pawl/${encodeURIComponent(token)}/confirm`, text("pawl.add")) +
          `<p style="${SMALL}"><a href="/match" style="${LINK}">${escapeHtml(text("pawl.notNow"))}</a></p>`,
      };
    case "verify":
      return {
        title: text("pawl.met", { name: state.dog.dogName }),
        inner:
          dogCard(state.dog) +
          paragraph("pawl.verify.body", { email: state.email }) +
          postButton("/api/auth/resend-verification", text("pawl.verify.resend")),
      };
    case "connected": {
      const heading = !state.justAdded
        ? "pawl.connected.title"
        : state.firstPawl
          ? "pawl.first.title"
          : "pawl.added.title";
      const other = { otherUserId: String(state.otherUserId) };
      return {
        title: text(heading, { name: state.dog.dogName }),
        inner:
          dogCard(state.dog) +
          paragraph("pawl.connected.body", { name: state.dog.dogName }) +
          postButton("/api/pawl/conversation", text("pawl.sendMessage"), other) +
          postButton("/api/pawl/conversation", text("pawl.planWalk"), { ...other, draft: "walk" }, true) +
          `<p style="${SMALL}"><a href="/friends" style="${LINK}">${escapeHtml(text("pawl.seeFriends"))}</a> · <a href="/match/create" style="${LINK}">${escapeHtml(text("pawl.addMyDog"))}</a></p>`,
      };
    }
  }
}

export function pawlPage(lang: Lang, token: string, state: PawlPageState, status: number): Response {
  const { title, inner } = body(lang, token, state);
  return pageShell({ lang, title, inner, status, headers: {
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "frame-ancestors 'none'",
    } });
}
