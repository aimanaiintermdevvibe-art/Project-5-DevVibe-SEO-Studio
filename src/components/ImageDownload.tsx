"use client";

import { useState } from "react";

/**
 * "Download" for a post image, with its SEO file name. Photos come through the app's download route;
 * diagrams (SVG) are turned into a PNG in the browser, because WordPress does not accept SVG uploads.
 */
export function ImageDownload({ kind, href, svgUrl, filename }: { kind: "photo" | "diagram"; href: string; svgUrl?: string; filename: string }) {
  const [busy, setBusy] = useState(false);
  if (kind !== "diagram" || !svgUrl) {
    return (
      <a className="btn ghost sm" href={href}>
        Download
      </a>
    );
  }
  const toPng = async () => {
    setBusy(true);
    try {
      const svg = await (await fetch(svgUrl)).text();
      const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("Could not read the diagram."));
        img.src = url;
      });
      const scale = 2; // sharp on high-resolution screens
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth * scale;
      canvas.height = img.naturalHeight * scale;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Could not create the PNG.");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${filename || "diagram"}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="btn ghost sm" onClick={toPng} disabled={busy}>
      {busy ? "Preparing…" : "Download PNG"}
    </button>
  );
}
