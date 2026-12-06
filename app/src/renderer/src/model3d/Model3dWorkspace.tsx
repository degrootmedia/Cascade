/**
 * The 3D Assistant (beta): a chat with the 3D agent on the left, the models its tools wrote on the right. The models
 * are the files of the working folder, grouped by name (`valve.glb` + `valve.png` is one model, `valve`); a model's
 * picture is the preview its tool rendered. A message can carry pictures for reference (attach, paste or drop).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AutoTextarea } from "../components/AutoTextarea.js";
import { confirmDestructive } from "../components/ConfirmDialog.js";
import { Transcript } from "../components/Transcript.js";
import { AttachFileIcon, XIcon } from "../components/icons.js";
import { hasDraggedFiles } from "../drag-files.js";
import { applyEvent, clearStreaming } from "../../../shared/chat-events.js";
import type { ChatAttachment, DisplayItem } from "../../../shared/ipc.js";
import { MODEL3D_MAX_PICTURES, fileSize, model3dCostLine, type Model3dCost, type Model3dModel, type Model3dServer } from "../../../shared/model3d.js";
import { isPictureType, toPicture } from "./pictures.js";
import "./model3d.css";

const EXAMPLES = [
  "A rusted valve wheel from a Soviet-era metro tunnel: five spokes, a thick rim, a hub on a short stem, about 40 cm across.",
  "A heavy metro car door, about 2 m tall: a riveted steel panel with a small round window and a recessed handle.",
  "A product mock-up of a ceramic diffuser bottle with a rounded shoulder and a wooden cap, about 18 cm tall.",
];

/** A file's address in the page: its mtime keeps the browser from showing an older picture under the same name. */
const fileUrl = (base: string, name: string, mtimeMs: number): string => `${base}${encodeURIComponent(name)}?v=${Math.round(mtimeMs)}`;

/** `canSee`: whether the chosen model takes pictures (undefined while unknown). */
export function Model3dWorkspace({ active, model, canSee, onOpenSettings }: { active: boolean; model: string; canSee?: boolean; onOpenSettings(): void }) {
  const [display, setDisplay] = useState<DisplayItem[]>([]);
  const [costs, setCosts] = useState<Model3dCost[]>([]);
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState<Model3dModel[]>([]);
  const [servers, setServers] = useState<Model3dServer[]>([]);
  const [mediaBase, setMediaBase] = useState("");
  const [work, setWork] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [pictures, setPictures] = useState<ChatAttachment[]>([]);
  const [pictureNote, setPictureNote] = useState<string | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const reload = useCallback(async () => {
    try {
      const v = await window.cascade.openModel3d();
      // During a request the transcript here is the live one, built from its events (the tab stays mounted when
      // hidden); the saved copy would end the reply being streamed and start the rest in a second bubble.
      setDisplay((prev) => (v.busy && prev.length > 0 ? prev : clearStreaming(v.display)));
      setCosts(v.costs);
      setBusy(v.busy);
      setModels(v.models);
      setServers(v.servers);
      setMediaBase(v.mediaBase);
      setWork(v.work);
      setLoaded(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  // Read everything again whenever the tab is shown: servers connect in the background.
  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  useEffect(
    () =>
      window.cascade.onModel3dEvent((event) => {
        switch (event.type) {
          case "agent":
            setDisplay((prev) => applyEvent(prev, event.event));
            break;
          case "busy":
            setBusy(event.busy);
            // The saved conversation is the whole truth once a request ends (its cost line is added there).
            if (!event.busy) void reload();
            break;
          case "models":
            setModels(event.models);
            break;
          case "cost":
            setCosts((prev) => [...prev, event.cost]);
            break;
          case "notice":
            void reload();
            break;
          case "servers":
            setServers(event.servers);
            break;
        }
      }),
    [reload]
  );

  /** Add pictures for reference: only picture files, at most MODEL3D_MAX_PICTURES per message, each shrunk to send. */
  const addPictures = async (files: Iterable<File>): Promise<void> => {
    const list = [...files];
    const usable = list.filter((f) => isPictureType(f.type));
    const notes: string[] = [];
    if (usable.length < list.length) notes.push("Only pictures (PNG, JPEG, WebP or GIF) can be attached.");
    const room = MODEL3D_MAX_PICTURES - pictures.length;
    if (usable.length > room) notes.push(`At most ${MODEL3D_MAX_PICTURES} pictures per message.`);
    const added: ChatAttachment[] = [];
    for (const f of usable.slice(0, Math.max(0, room))) {
      try {
        const p = await toPicture(f);
        if (p) added.push(p);
      } catch (e) {
        notes.push(`${f.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setPictures((prev) => [...prev, ...added].slice(0, MODEL3D_MAX_PICTURES));
    setPictureNote(notes.length ? notes.join(" ") : null);
  };

  const send = (): void => {
    const t = text.trim();
    if ((!t && pictures.length === 0) || busy) return;
    const sent = pictures;
    setText("");
    setPictures([]);
    setPictureNote(null);
    setError(null);
    // Shown at once; the saved conversation replaces it when the request ends.
    setDisplay((prev) => [...prev, { kind: "user", text: t || "Use the attached pictures as reference.", ...(sent.length ? { attachments: sent } : {}) }]);
    void window.cascade.sendModel3d(t, sent).then((started) => {
      if (!started) void reload();
    });
  };

  const newChat = async (): Promise<void> => {
    const ok = await confirmDestructive({ title: "Start a new chat?", body: "The conversation is cleared. The models stay in the gallery and in the folder.", confirmLabel: "New chat", danger: false });
    if (!ok) return;
    try {
      const v = await window.cascade.clearModel3d();
      setDisplay(v.display);
      setCosts(v.costs);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const ready = servers.some((s) => s.connected);
  const last = costs[costs.length - 1];
  const chosen = models.find((m) => m.stem === selected) ?? null;

  return (
    <div className="m3-workspace" data-testid="model3d-workspace">
      <section
        className="m3-chat"
        aria-label="3D Assistant chat"
        // A file dropped here is always taken from the browser (left to it, the window would open the file), and
        // added only when the assistant is free.
        onDragOver={(e) => {
          if (!hasDraggedFiles(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = busy ? "none" : "copy";
        }}
        onDrop={(e) => {
          if (!hasDraggedFiles(e.dataTransfer)) return;
          e.preventDefault();
          if (!busy) void addPictures(e.dataTransfer.files);
        }}
      >
        <header className="m3-head">
          <strong>3D Assistant</strong>
          <span className="m3-beta">beta</span>
          <button className="m3-link" onClick={() => void newChat()} disabled={busy || display.length === 0}>
            New chat
          </button>
        </header>
        {display.length === 0 ? (
          <div className="m3-empty">
            <h3>Describe a 3D model</h3>
            <p>The assistant models it with your 3D tools (Forma), checks that it is a closed, valid solid, and saves a .glb with a preview picture to the gallery on the right.</p>
            <p className="m3-dim">Use a preview as a storyboard reference or start frame; open the .glb in Blender or add it to a Mograph project.</p>
            <div className="m3-examples">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  className="m3-example"
                  onClick={() => {
                    setText(ex);
                    boxRef.current?.focus();
                  }}
                >
                  {ex}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <Transcript items={display} pictures />
        )}
        {(last || error) && (
          <div className="m3-status">
            {error && <div className="m3-error">{error}</div>}
            {last && !busy && (
              <div className="m3-cost" data-testid="model3d-cost" title={`${last.model} via ${last.provider}`}>
                Last request: {model3dCostLine(last)}
              </div>
            )}
          </div>
        )}
        {(pictures.length > 0 || pictureNote) && (
          <div className="attachments m3-pictures" data-testid="model3d-pictures">
            {pictures.map((p, i) => (
              <div key={i} className="attachment" title={p.name}>
                <img src={p.dataUrl} alt={p.name} />
                <button aria-label={`Remove ${p.name}`} onClick={() => setPictures((prev) => prev.filter((_, j) => j !== i))}>
                  <XIcon size={11} />
                </button>
              </div>
            ))}
            {pictures.length > 0 && canSee === false && <span className="attach-warning">{model} can't see pictures: pick a model with image input</span>}
            {pictureNote && <span className="m3-dim">{pictureNote}</span>}
          </div>
        )}
        <div className="composer m3-composer">
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            hidden
            data-testid="model3d-picture-input"
            onChange={(e) => {
              if (e.target.files) void addPictures(e.target.files);
              e.target.value = "";
            }}
          />
          <button className="attach" title="Attach pictures for reference" aria-label="Attach pictures for reference" disabled={busy} onClick={() => fileRef.current?.click()}>
            <AttachFileIcon size={18} className="attach-glyph" />
          </button>
          <AutoTextarea
            ref={boxRef}
            value={text}
            maxHeight={220}
            placeholder={busy ? "The assistant is working…" : "Describe a model, or a change to one"}
            aria-label="Message to the 3D Assistant"
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              // A pasted picture (a screenshot, a copied image) is attached; pasted text goes in as usual.
              const files = [...e.clipboardData.files].filter((f) => isPictureType(f.type));
              if (!files.length) return;
              e.preventDefault();
              void addPictures(files);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          {busy ? (
            <button className="stop" onClick={() => window.cascade.stopModel3d()}>
              Stop
            </button>
          ) : (
            <button className="send" disabled={!text.trim() && pictures.length === 0} onClick={send}>
              Send
            </button>
          )}
        </div>
        <div className="m3-model-line">Model: {model || "none selected (pick one at the top right)"}</div>
      </section>

      <section className="m3-gallery" aria-label="3D models">
        <header className="m3-head">
          <strong>Models</strong>
          <span className="m3-dim">{models.length ? `${models.length}` : ""}</span>
          <span className="m3-servers" data-testid="model3d-servers">
            {loaded && servers.length === 0 && "No 3D tools switched on"}
            {servers.map((s) => (
              <span key={s.name} className={"m3-server" + (s.connected ? " on" : "")} title={s.error ?? (s.connected ? `${s.toolCount} tools` : "not connected yet")}>
                {s.name} · {s.connected ? `${s.toolCount} tools` : s.error ? "error" : "starting"}
              </span>
            ))}
          </span>
          <button className="m3-link" onClick={() => void window.cascade.openModel3dFolder()} title={work}>
            Open folder
          </button>
        </header>
        {loaded && !ready && (
          <div className="m3-setup" data-testid="model3d-setup">
            {servers.length === 0 ? (
              <p>
                No 3D tools are switched on. In Settings &gt; MCP servers, add Forma (a local command server) and tick “3D” next to it.
              </p>
            ) : (
              <p>The 3D tools are not connected{servers.some((s) => s.error) ? `: ${servers.find((s) => s.error)?.error}` : " yet. They start in the background."}</p>
            )}
            <button onClick={onOpenSettings}>Open Settings</button>
          </div>
        )}
        {chosen && (
          <div className="m3-detail" data-testid="model3d-detail">
            {chosen.preview ? <img className="m3-detail-img" src={fileUrl(mediaBase, chosen.preview, chosen.mtimeMs)} alt={`Preview of ${chosen.stem}`} /> : <div className="m3-noimg">No preview</div>}
            <div className="m3-detail-side">
              <strong>{chosen.stem}</strong>
              <ul className="m3-files">
                {chosen.files.map((f) => (
                  <li key={f.name}>
                    <button className="m3-link" onClick={() => void window.cascade.revealModel3dFile(f.name)} title="Show in folder">
                      {f.name}
                    </button>
                    <span className="m3-dim">{fileSize(f.bytes)}</span>
                  </li>
                ))}
              </ul>
              <button className="m3-link" onClick={() => setSelected(null)}>
                Close
              </button>
            </div>
          </div>
        )}
        {models.length === 0 ? (
          <div className="m3-gallery-empty m3-dim">The models the assistant makes appear here.</div>
        ) : (
          <div className="m3-grid" data-testid="model3d-grid">
            {models.map((m) => (
              <button key={m.stem} className={"m3-card" + (m.stem === selected ? " selected" : "")} onClick={() => setSelected(m.stem === selected ? null : m.stem)} data-stem={m.stem}>
                {m.preview ? <img src={fileUrl(mediaBase, m.preview, m.mtimeMs)} alt="" loading="lazy" /> : <span className="m3-noimg">No preview</span>}
                <span className="m3-card-name">{m.stem}</span>
                <span className="m3-card-files">{m.files.map((f) => f.ext).join(" · ")}</span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
