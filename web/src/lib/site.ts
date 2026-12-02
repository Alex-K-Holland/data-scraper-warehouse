import { useEffect } from "react";

export const SITE_TITLE = "Flood claims outside declared disasters";
/** Public repository link; empty until the repo is made public (M5). Nothing is shown while empty. */
export const GITHUB_URL = "";
export const AUTHOR = "Alex K. Holland";
/** M4 pages (Map, Disasters, Undeclared floods): routes exist, nav links only when true. */
export const SHOW_M4_PAGES = false;

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · ${SITE_TITLE}` : SITE_TITLE;
  }, [title]);
}
