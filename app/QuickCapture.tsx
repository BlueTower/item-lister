"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_ITEM_PHOTOS } from "@/lib/capture";
import type { ItemGroup, Photo } from "@/lib/types";

type CameraState = "starting" | "live" | "unavailable";

interface QuickCaptureProps {
  tray: Photo[];
  items: ItemGroup[];
  importProgress: string;
  error: string | null;
  ebayConnected: boolean;
  onAddFiles: (files: File[]) => Promise<void>;
  onRemovePhoto: (id: string) => void;
  onSubmit: (notes: string) => void;
  onOpenListings: () => void;
  onBatchMode: () => void;
}

function itemStatus(g: ItemGroup): string {
  if (g.status === "writing") return "Writing the listing…";
  if (g.status === "error")
    return `Failed: ${g.error || "retry from the listings"}`;
  if (g.status === "idle") return "Waiting…";
  if (g.postStatus === "posted") return "Live on eBay";
  if (g.postStatus === "posting") return "Saving to eBay…";
  if (g.postStatus === "drafted") return "Draft saved in eBay";
  if (g.postStatus === "error") return "Needs a look before it can be saved";
  if (g.soldStatus === "loading") return "Checking sold prices…";
  return "Ready to review";
}

/**
 * Camera-first intake for one item at a time: shoot a few photos, type a note,
 * submit. Each submission becomes its own listing and the camera is ready for
 * the next item straight away.
 */
export function QuickCapture({
  tray,
  items,
  importProgress,
  error,
  ebayConnected,
  onAddFiles,
  onRemovePhoto,
  onSubmit,
  onOpenListings,
  onBatchMode,
}: QuickCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraAppRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const [camera, setCamera] = useState<CameraState>("starting");
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState(0);
  const [flash, setFlash] = useState(false);
  // Shots are handed to the importer one at a time so a fast second tap is
  // queued instead of dropped while the first photo is still being resized.
  const chain = useRef<Promise<void>>(Promise.resolve());
  const latestAdd = useRef(onAddFiles);
  latestAdd.current = onAddFiles;

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const startCamera = useCallback(async () => {
    if (streamRef.current) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamera("unavailable");
      return;
    }
    setCamera("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 2560 },
          height: { ideal: 1920 },
        },
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        return;
      }
      video.srcObject = stream;
      await video.play().catch(() => {});
      setCamera("live");
    } catch {
      // Permission denied, no camera, or an insecure (non-HTTPS) page.
      setCamera("unavailable");
    }
  }, []);

  // Open the camera as soon as the screen appears, and let go of it whenever
  // the app is in the background so other apps can use it.
  useEffect(() => {
    void startCamera();
    const onVisibility = () => {
      if (document.hidden) stopCamera();
      else void startCamera();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stopCamera();
    };
  }, [startCamera, stopCamera]);

  const enqueue = (files: File[]) => {
    if (!files.length) return;
    setPending((n) => n + files.length);
    chain.current = chain.current
      .then(() => latestAdd.current(files))
      .catch(() => {})
      .finally(() => setPending((n) => Math.max(0, n - files.length)));
  };

  const shoot = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    setFlash(true);
    setTimeout(() => setFlash(false), 120);
    canvas.toBlob(
      (blob) => {
        if (blob)
          enqueue([
            new File([blob], `capture-${Date.now()}.jpg`, {
              type: "image/jpeg",
            }),
          ]);
      },
      "image/jpeg",
      0.92,
    );
  };

  const pickFiles = (list: FileList | null) => {
    enqueue(Array.from(list ?? []).filter((f) => f.type.startsWith("image/")));
  };

  const count = tray.length + pending;
  const tooMany = tray.length > MAX_ITEM_PHOTOS;
  const busy = pending > 0 || Boolean(importProgress);
  const canSubmit = tray.length > 0 && !tooMany && !busy;
  const recent = [...items].reverse().slice(0, 5);

  return (
    <section className="panel capture" aria-labelledby="capture-heading">
      <h2 id="capture-heading" className="section-label">
        Photograph one item
      </h2>

      <div className={`viewfinder${flash ? " flash" : ""}`}>
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          aria-label="Camera preview"
          hidden={camera !== "live"}
        />
        {camera === "starting" && (
          <p className="viewfinder-msg">
            <span className="spinner" aria-hidden="true" /> Opening camera…
          </p>
        )}
        {camera === "unavailable" && (
          <p className="viewfinder-msg">
            The in-page camera isn&rsquo;t available. Allow camera access for
            this site, or use your phone&rsquo;s camera app below.
          </p>
        )}
        {camera === "live" && (
          <button
            type="button"
            className="shutter"
            onClick={shoot}
            disabled={tray.length + pending >= MAX_ITEM_PHOTOS}
            aria-label="Take photo"
          />
        )}
      </div>

      <div className="capture-alt">
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => cameraAppRef.current?.click()}
        >
          📷 Use camera app
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => galleryRef.current?.click()}
        >
          🖼️ Add from gallery
        </button>
        {camera === "unavailable" && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void startCamera()}
          >
            ↻ Try camera again
          </button>
        )}
        <input
          ref={cameraAppRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            pickFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          ref={galleryRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            pickFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      <p className="capture-count" aria-live="polite">
        {count === 0
          ? "No photos yet. The first photo becomes the cover."
          : `${tray.length} photo${tray.length === 1 ? "" : "s"} for this item${pending ? ` · preparing ${pending} more…` : ""}`}
      </p>

      {tray.length > 0 && (
        <div className="thumbs" aria-label="Photos for this item">
          {tray.map((p) => (
            <div className="thumb" key={p.id}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.previewUrl} alt="" />
              <button
                type="button"
                aria-label="Remove photo"
                onClick={() => onRemovePhoto(p.id)}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="field">
        <label htmlFor="capture-notes">
          Notes{" "}
          <span
            style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}
          >
            (optional: condition, tested or not, what&rsquo;s included)
          </span>
        </label>
        <textarea
          id="capture-notes"
          rows={3}
          maxLength={1500}
          // Chrome on Android pops a spelling menu when a red-underlined word
          // is tapped, and while it is open the keyboard's backspace deletes
          // nothing and the keyboard closes. Claude tidies the wording anyway,
          // and Gboard still offers its own suggestions above the keys.
          spellCheck={false}
          autoCapitalize="sentences"
          value={notes}
          placeholder="e.g. Works, tested. Small crack top corner. Includes charger and battery."
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>

      {tooMany && (
        <p className="note note-error" role="alert">
          eBay allows {MAX_ITEM_PHOTOS} photos per listing. Remove{" "}
          {tray.length - MAX_ITEM_PHOTOS} before submitting.
        </p>
      )}
      {error && (
        <p className="note note-error" role="alert">
          {error}
        </p>
      )}

      <div className="result-actions" style={{ borderTop: "none" }}>
        <button
          type="button"
          className="btn btn-primary capture-submit"
          disabled={!canSubmit}
          onClick={() => {
            onSubmit(notes);
            setNotes("");
          }}
        >
          {busy ? (
            <>
              <span className="spinner" aria-hidden="true" /> Preparing photos…
            </>
          ) : (
            <>Submit item{tray.length ? ` (${tray.length})` : ""}</>
          )}
        </button>
      </div>
      <p className="field-hint">
        Submitting writes the listing, looks up recent sold prices and
        {ebayConnected
          ? " saves it to your eBay account as a draft. Nothing goes live until you publish it."
          : " keeps it here as a draft. Connect eBay (top of page) to save drafts to your account."}
      </p>

      {recent.length > 0 && (
        <div className="capture-recent">
          <h3 className="section-label">Submitted items</h3>
          <ul>
            {recent.map((g) => (
              <li key={g.id}>
                <strong>{g.listing?.title || g.name}</strong>
                <span>{itemStatus(g)}</span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onOpenListings}
          >
            Review {items.length} listing{items.length === 1 ? "" : "s"} →
          </button>
        </div>
      )}

      <p className="capture-switch">
        Have a pile of photos for many items?{" "}
        <button type="button" className="comps-use" onClick={onBatchMode}>
          Use batch upload instead
        </button>
      </p>
    </section>
  );
}
