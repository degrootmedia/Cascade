/**
 * Rules for capturing a web page into a project. The user approves one
 * address; the page may move within that site (http to https, a "www." in
 * front, another path) but may not take the capture somewhere else.
 */

const site = (hostname: string): string => hostname.toLowerCase().replace(/^www\./, "");

/** Whether a navigation or redirect stays on the site the user approved. */
export function staysOnApprovedSite(approvedUrl: string, nextUrl: string): boolean {
  try {
    const approved = new URL(approvedUrl);
    const next = new URL(nextUrl);
    if (next.protocol !== "https:" && next.protocol !== "http:") return false;
    // A page approved over https is not followed down to http.
    if (approved.protocol === "https:" && next.protocol !== "https:") return false;
    return site(approved.hostname) === site(next.hostname);
  } catch {
    return false;
  }
}
