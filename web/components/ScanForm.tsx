"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
async function toJpeg(file: File): Promise<Blob> {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Encoding failed")), "image/jpeg", 0.85),
    );
  } catch {
    throw new Error("Could not read this photo. Try a JPEG or PNG.");
  } finally {
    bitmap?.close();
  }
}
const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
export function ScanForm() {
  const [name, setName] = useState("");
  const [source, setSource] = useState<"photo" | "url">("photo");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(false);
  const [existing, setExisting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const created = useRef<{ name: string; id: string } | null>(null);
  useEffect(() => {
    let live = true;
    const id = new URLSearchParams(location.search).get("r");
    if (!id) {
      setLoading(false);
      return;
    }
    setExisting(true);
    api
      .restaurant(id)
      .then((r) => {
        if (live) {
          setName(r.name);
          created.current = { name: r.name, id: r.id };
        }
      })
      .catch(() => {
        if (live) {
          setLoadError(true);
          setProblem(true);
          setStatus(
            "Couldn’t load this restaurant. Close and reopen the scanner to try again.",
          );
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !name.trim() ||
      busy ||
      loading ||
      loadError ||
      (source === "photo" && !file)
    )
      return;
    setBusy(true);
    setProblem(false);
    setStatus("Reading the menu…");
    try {
      // PDFs go up as they are; photos are converted to a JPEG the vision model can read.
      const photo = source === "photo" ? (isPdf(file!) ? file! : await toJpeg(file!)) : null;
      // An existing restaurant (opened from its row) gets a new menu. A new one is created by the server only if
      // its menu reads, so a failed scan never leaves an empty restaurant behind.
      const result = created.current
        ? photo
          ? await api.scan(created.current.id, photo)
          : await api.importMenu(created.current.id, url)
        : photo
          ? await api.scanNew(name.trim(), photo)
          : await api.importNew(name.trim(), url);
      if (result.status !== "active") {
        setProblem(true);
        setStatus(
          result.message ??
            "We couldn’t read every dish. Try another photo or menu link.",
        );
        return;
      }
      const id = created.current?.id ?? (result as { id?: string }).id;
      if (!id) throw new Error("Couldn’t open the new restaurant. Please try again.");
      location.href = `/results/?r=${id}`;
    } catch (e) {
      setProblem(true);
      setStatus(
        e instanceof Error
          ? e.message
          : "Couldn’t import this menu. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit}>
      <p className="sub">
        Bring the menu to the table. We’ll read its dishes and prices.
      </p>
      <fieldset disabled={busy || loading || loadError} className="form-fields">
        <fieldset>
          <legend>
            Restaurant name{" "}
            <span className={`status-pill${name.trim() ? "" : " required"}`}>
              {name.trim() ? "✓ Active" : "Required"}
            </span>
          </legend>
          <input
            type="search"
            aria-label="Restaurant name"
            placeholder="Restaurant name"
            readOnly={existing}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </fieldset>
        <fieldset>
          <legend>
            Menu source <span className="status-pill required">Required</span>
          </legend>
          <div className="source-switch scan-switch" aria-label="Import method">
            <button
              type="button"
              aria-pressed={source === "photo"}
              onClick={() => setSource("photo")}
            >
              Photo
            </button>
            <button
              type="button"
              aria-pressed={source === "url"}
              onClick={() => setSource("url")}
            >
              Web or PDF link
            </button>
          </div>
          {source === "photo" ? (
            <div className="upload-zone">
              <svg
                width="32"
                height="32"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                aria-hidden="true"
              >
                <path d="M4 7h4l2-3h4l2 3h4v13H4z" />
                <circle cx="12" cy="13" r="4" />
              </svg>
              <h3>{file ? file.name : "A clear photo is all it takes"}</h3>
              <p className="field-help">
                Include dish names and prices. A JPEG, PNG or phone photo, or a
                PDF of the menu.
              </p>
              <div className="upload-actions">
                <label className="button secondary file-control">
                  Take a photo
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/heic,image/heif"
                    capture="environment"
                    onChange={(e) => {
                      setFile(e.target.files?.[0] ?? null);
                      setStatus("");
                    }}
                  />
                </label>
                <label className="button secondary file-control">
                  Upload photo or PDF
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/heic,image/heif,application/pdf,.pdf"
                    onChange={(e) => {
                      setFile(e.target.files?.[0] ?? null);
                      setStatus("");
                    }}
                  />
                </label>
              </div>
            </div>
          ) : (
            <div className="url-field">
              <label htmlFor="menu-url">Menu page or PDF URL</label>
              <input
                id="menu-url"
                type="url"
                placeholder="https://restaurant.com/menu.pdf"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              <p className="field-help">
                Paste a public web page, ordering page or PDF link. For a paper
                menu, use a photo.
              </p>
            </div>
          )}
        </fieldset>
      </fieldset>
      <div className="form-footer">
        <button
          className="button block"
          disabled={
            busy ||
            loading ||
            loadError ||
            !name.trim() ||
            (source === "photo" ? !file : !url.trim())
          }
        >
          {busy ? (
            <>
              <span className="spinner" /> Reading menu…
            </>
          ) : (
            "Find What’s Good"
          )}
        </button>
        {status && (
          <p className="notice" role={problem ? "alert" : "status"}>
            {status}
          </p>
        )}
      </div>
    </form>
  );
}
