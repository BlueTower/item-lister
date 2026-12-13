"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_ITEM_PHOTOS } from "@/lib/capture";
import type { ItemGroup, Photo } from "@/lib/types";

type CameraState = "starting" | "live" | "unavailable";

// Still photos are sharper than a video frame: ImageCapture uses the camera's
// autofocus and still pipeline. Cap the long edge near the upload size so a
// 12MP phone sensor isn't decoded just to be shrunk again.
const STILL_LONG_EDGE = 2400;
const STILL_TIMEOUT_MS = 2500;

type TrackCaps = MediaTrackCapabilities & {
  focusMode?: string[];
  torch?: boolean;
  pointsOfInterest?: boolean;
};

function snapToRange(value: number, range: MediaSettingsRange): number | undefined {
  if (range.max === undefined || range.min === undefined) return undefined;
  const step = range.step && range.step > 0 ? range.step : 1;
  const clamped = Math.min(range.max, Math.max(range.min, value));
  const snapped = range.min + Math.round((clamped - range.min) / step) * step;
  return Math.min(range.max, Math.max(range.min, snapped));
}

function stillSettings(caps: PhotoCapabilities): PhotoSettings | undefined {
  const width = caps.imageWidth;
  const height = caps.imageHeight;
  if (!width?.max || !height?.max) return undefined;
  const scale = Math.min(1, STILL_LONG_EDGE / Math.max(width.max, height.max));
  const imageWidth = snapToRange(Math.round(width.max * scale), width);
  const imageHeight = snapToRange(Math.round(height.max * scale), height);
  if (!imageWidth || !imageHeight) return undefined;
  return { imageWidth, imageHeight };
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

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
  const captureRef = useRef<ImageCapture | null>(null);
  const photoSettingsRef = useRef<PhotoSettings | undefined>(undefined);
  const cameraAppRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const [camera, setCamera] = useState<CameraState>("starting");
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState(0);
  const [flash, setFlash] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [canTorch, setCanTorch] = useState(false);
  const [canFocus, setCanFocus] = useState(false);
  // Shots are handed to the importer one at a time so a fast second tap is
  // queued instead of dropped while the first photo is still being resized.
  const chain = useRef<Promise<void>>(Promise.resolve());
  const latestAdd = useRef(onAddFiles);
  latestAdd.current = onAddFiles;
  // Phones reject a second takePhoto() while the first is still exposing.
  const shooting = useRef(false);
  const queuedShots = useRef(0);

  const stopCamera = useCallback(() => {
    captureRef.current = null;
    photoSettingsRef.current = undefined;
    setTorchOn(false);
    setCanTorch(false);
    setCanFocus(false);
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
      // Preview stays modest so the viewfinder is smooth. Sharpness comes
      // from ImageCapture.takePhoto(), not from this video stream.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 960, max: 1440 },
          frameRate: { ideal: 30 },
        },
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        return;
      }
      const track = stream.getVideoTracks()[0];
      const caps = track?.getCapabilities?.() as TrackCaps | undefined;
      if (track && caps?.focusMode?.includes("continuous")) {
        await track
          .applyConstraints({
            advanced: [{ focusMode: "continuous" }],
          } as unknown as MediaTrackConstraints)
          .catch(() => {});
      }
      setCanTorch(Boolean(caps?.torch));
      setCanFocus(
        Boolean(caps?.pointsOfInterest && caps.focusMode?.includes("single-shot")),
      );
      video.srcObject = stream;
      await video.play().catch(() => {});
      setCamera("live");
      // Don't block the viewfinder on still-photo setup. Capabilities can be
      // slow, and a failure just means the next shot uses the preview frame.
      if (track && typeof ImageCapture !== "undefined") {
        try {
          const capture = new ImageCapture(track);
          captureRef.current = capture;
          void capture
            .getPhotoCapabilities()
            .then((caps) => {
              if (captureRef.current === capture)
                photoSettingsRef.current = stillSettings(caps);
            })
            .catch(() => {
              if (captureRef.current === capture) captureRef.current = null;
            });
        } catch {
          captureRef.current = null;
        }
      }
    } catch {
      // Permission denied, no camera, or an insecure (non-HTTPS) page.
      captureRef.current = null;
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

  const grabFrame = (): Promise<File | null> => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return Promise.resolve(null);
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return Promise.resolve(null);
    ctx.drawImage(video, 0, 0);
    return new Promise((resolve) => {
      canvas.toBlob(
        (blob) => {
          canvas.width = 0;
          canvas.height = 0;
          resolve(
            blob
              ? new File([blob], `capture-${Date.now()}.jpg`, {
                  type: "image/jpeg",
                })
              : null,
          );
        },
        "image/jpeg",
        0.92,
      );
    });
  };

  const takeOne = async (): Promise<File | null> => {
    const capture = captureRef.current;
    if (capture) {
      try {
        const blob = await withTimeout(
          capture.takePhoto(photoSettingsRef.current),
          STILL_TIMEOUT_MS,
        );
        if (blob.size > 0) {
          return new File([blob], `capture-${Date.now()}.jpg`, {
            type: blob.type || "image/jpeg",
          });
        }
      } catch {
        // This camera can't take a still. Later taps use the preview frame
        // immediately instead of waiting out another timeout.
        captureRef.current = null;
      }
    }
    return grabFrame();
  };

  const pumpShots = async () => {
    if (shooting.current) return;
    shooting.current = true;
    try {
      while (queuedShots.current > 0) {
        queuedShots.current -= 1;
        setFlash(true);
        window.setTimeout(() => setFlash(false), 120);
        const file = await takeOne();
        if (file) enqueue([file]);
      }
    } finally {
      shooting.current = false;
      if (queuedShots.current > 0) void pumpShots();
    }
  };

  const shoot = () => {
    const video = videoRef.current;
    if (!video?.videoWidth && !captureRef.current) return;
    queuedShots.current += 1;
    void pumpShots();
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next }],
      } as unknown as MediaTrackConstraints);
      setTorchOn(next);
    } catch {
      setCanTorch(false);
      setTorchOn(false);
    }
  };

  const focusAt = async (event: React.PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !canFocus) return;
    const box = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width;
    const y = (event.clientY - box.top) / box.height;
    if (x < 0 || y < 0 || x > 1 || y > 1) return;
    try {
      await track.applyConstraints({
        advanced: [{ focusMode: "single-shot", pointsOfInterest: [{ x, y }] }],
      } as unknown as MediaTrackConstraints);
    } catch {
      setCanFocus(false);
    }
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

      <div
        className={`viewfinder${flash ? " flash" : ""}`}
        onPointerDown={(event) => void focusAt(event)}
      >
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
        {canTorch && (
          <button
            type="button"
            className="btn btn-ghost"
            aria-pressed={torchOn}
            onClick={() => void toggleTorch()}
          >
            {torchOn ? "🔦 Light on" : "🔦 Light"}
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
