/**
 * Whether a request most likely comes from a phone, from `Sec-CH-UA-Mobile`
 * (Chromium sends it unasked) or else the user agent.
 *
 * Only a first guess at the layout (ISS-120): the browser measures the real
 * screen and corrects it. Tablets are 768px or wider, so they count as not a
 * phone — old iPads say "Mobile", Android tablets do not.
 */
export function looksLikePhone(clientHint: string | null, userAgent: string | null): boolean {
  if (clientHint === "?1") return true;
  if (clientHint === "?0") return false;
  return /Mobi/i.test(userAgent ?? "") && !/iPad/i.test(userAgent ?? "");
}
