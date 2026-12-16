"use client";

import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** Subtle Android install hint when Chrome offers add-to-home-screen. */
export function InstallPrompt() {
  const deferred = useRef<BeforeInstallPromptEvent | null>(null);
  const [show, setShow] = useState(false);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(display-mode: standalone)").matches) return;
    const onBip = (e: Event) => {
      e.preventDefault();
      deferred.current = e as BeforeInstallPromptEvent;
      setShow(true);
    };
    window.addEventListener("beforeinstallprompt", onBip);
    return () => window.removeEventListener("beforeinstallprompt", onBip);
  }, []);

  if (!show || hidden) return null;

  return (
    <p className="install-hint" role="note">
      Install for faster camera access:{" "}
      <button
        type="button"
        className="comps-use"
        onClick={async () => {
          const evt = deferred.current;
          if (!evt) return;
          await evt.prompt();
          await evt.userChoice;
          deferred.current = null;
          setHidden(true);
        }}
      >
        Add to Home screen
      </button>{" "}
      <button
        type="button"
        className="btn-ghost"
        aria-label="Dismiss install hint"
        onClick={() => setHidden(true)}
      >
        <X />
      </button>
    </p>
  );
}
