import { useEffect } from "react";

export const SITE_TITLE = "Flood claims outside declared disasters";
/** Public repository link; empty until the repo is made public (M5). */
export const GITHUB_URL = "";

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · ${SITE_TITLE}` : SITE_TITLE;
  }, [title]);
}
