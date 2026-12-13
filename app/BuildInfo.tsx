"use client";

import { useEffect, useState } from "react";

const version = process.env.NEXT_PUBLIC_APP_VERSION;
const sha = process.env.NEXT_PUBLIC_BUILD_SHA;
const builtAt = process.env.NEXT_PUBLIC_BUILD_TIME;

/** Deploy version and the date/time of the last deploy, shown at the page bottom. */
export function BuildInfo() {
  // Formatted after mount so the server and browser never disagree on time zone.
  const [when, setWhen] = useState("");
  useEffect(() => {
    if (!builtAt) return;
    const d = new Date(builtAt);
    if (!Number.isNaN(d.getTime()))
      setWhen(
        d.toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        }),
      );
  }, []);

  return (
    <p className="build-info" data-testid="build-info">
      v{version || "dev"}
      {sha ? ` (${sha})` : ""}
      {when ? ` · deployed ${when}` : ""}
    </p>
  );
}
