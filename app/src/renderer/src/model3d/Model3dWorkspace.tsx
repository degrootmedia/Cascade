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
import { MODEL3D_MAX_PICTURES, fileSize, madeByWords, model3dCostLine, originWords, type Model3dCost, type Model3dExternal, type Model3dMade, type Model3dMode, type Model3dModel, type Model3dOwner, type Model3dServer, type Model3dTripo } from "../../../shared/model3d.js";
import type { MographMeta } from "../../../shared/mograph/types.js";
import { SegmentedToggle } from "../components/SegmentedToggle.js";
import { isPictureType, toPicture } from "./pictures.js";
import "./model3d.css";

const EXAMPLES: Record<Model3dMode, string[]> = {
  forma: [
    "A rusted valve wheel from a Soviet-era metro tunnel: five spokes, a thick rim, a hub on a short stem, about 40 cm across.",
    "A heavy metro car door, about 2 m tall: a riveted steel panel with a small round window and a recessed handle.",
    "A product mock-up of a ceramic diffuser bottle with a rounded shoulder and a wooden cap, about 18 cm tall.",
    "Use Tripo to make a cartoon fox sitting upright, then rig it and make it wave.",
  ],
  tripo: [
    "A weathered wooden treasure chest with iron bands and a brass lock, about 60 cm wide.",
    "A vintage brass desk lamp with a green glass shade.",
    "A stylised cartoon fox sitting upright, orange fur with a white chest.",
  ],
};

/**
 * The modes as the toggle shows them: who builds a new shape when the message does not say (naming Tripo wins). Both
 * have all of Tripo Studio's tools when signed in.
 */
const MODES = [
  { id: "forma" as const, label: "Forma", title: "Forma builds new shapes to exact sizes, locally; Tripo paints them and does anything you ask Tripo for (Tripo Studio credits)" },
  { id: "tripo" as const, label: "Tripo", title: "Tripo Studio does it all: models from words or pictures, textures, rigs, animation, remeshing (Tripo Studio credits)" },
];

/** The Tripo connection in a few words, for the gallery's server line. */
function tripoWords(t: Model3dTripo): string {
  switch (t.state) {
    case "connected":
      return "signed in";
    case "signed-in":
      return "signed in";
    case "connecting":
      return "connecting";
    case "signing-in":
      return "signing in";
    case "error":
      return "error";
    default:
      return "signed out";
  }
}

/** Who made a gallery model and where it was asked for, as chips: "Tripo", "Mograph · Cave". */
function MadeChips({ made }: { made: Model3dMade }) {
  return (
    <span className="m3-card-made" data-testid="model3d-made-chips">
      <span className={`m3-chip ${made.by}`} title={madeByWords(made)}>
        {made.by === "tripo" ? "Tripo" : "Forma"}
      </span>
      {made.for && (
        <span className="m3-chip for" title={`Asked for by the Mograph Assistant for “${made.for.projectName}”`}>
          {originWords(made.for)}
        </span>
      )}
    </span>
  );
}

/** A file's address in the page: its mtime keeps the browser from showing an older picture under the same name. */
const fileUrl = (base: string, name: string, mtimeMs: number): string => `${base}${encodeURIComponent(name)}?v=${Math.round(mtimeMs)}`;

/**
 * "Add to Mograph project": the model's .glb goes into a Mograph project's assets through the Mograph tab's own import
 * (checked, packed, its picture drawn with three.js), ready to place as a 3D object.
 */
function ToMograph({ model, productionId }: { model: Model3dModel; productionId: string }) {
  const file = model.files.find((f) => f.ext === "glb") ?? model.files.find((f) => f.ext === "gltf");
  const [projects, setProjects] = useState<MographMeta[] | null>(null);
  const [target, setTarget] = useState("");
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!file) return;
    let live = true;
    void window.cascade.listMographs(productionId).then((list) => {
      if (!live) return;
      setProjects(list);
      setTarget((t) => t || list[0]?.id || "");
    });
    return () => {
      live = false;
    };
  }, [file, productionId]);
  if (!file) return null;
  const add = async (): Promise<void> => {
    setWorking(true);
    setResult(null);
    const r = await window.cascade.addModel3dToMograph(productionId, target, file.name);
    setWorking(false);
    const title = projects?.find((p) => p.id === target)?.title ?? "the video";
    setResult(r.ok ? { ok: true, text: `Added to “${title}” (${r.rel}). Place it from Mograph Suite's Assets.` } : { ok: false, text: r.error });
  };
  return (
    <div className="m3-to-mograph" data-testid="model3d-to-mograph">
      {projects && projects.length === 0 ? (
        <span className="m3-dim">No Mograph project yet: make one in the Mograph tab to add this model to it.</span>
      ) : (
        <>
          <select aria-label="Mograph project" value={target} onChange={(e) => setTarget(e.target.value)} disabled={!projects || working}>
            {(projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          <button onClick={() => void add()} disabled={!target || working}>
            {working ? "Adding…" : "Add to Mograph project"}
          </button>
        </>
      )}
      {result && <span className={result.ok ? "m3-dim" : "m3-error"}>{result.text}</span>}
    </div>
  );
}

/** `canSee`: whether the chosen model takes pictures (undefined while unknown). */
export function Model3dWorkspace({ productionId, active, model, canSee, onOpenSettings }: { /** The production whose 3D Suite this is. */ productionId: string; active: boolean; model: string; canSee?: boolean; onOpenSettings(): void }) {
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
  const [mode, setMode] = useState<Model3dMode>("forma");
  const [tripo, setTripo] = useState<Model3dTripo>({ state: "signed-out" });
  /** A Mograph Assistant request the 3D Assistant is working on (its own context: not in this chat). */
  const [external, setExternal] = useState<Model3dExternal | null>(null);
  /** The production whose request holds the 3D Suite (one at a time, for every production), or null. */
  const [owner, setOwner] = useState<Model3dOwner | null>(null);
  /** Another production's request holds the 3D Suite: this one waits, and may stop it. */
  const elsewhere = busy && owner !== null && owner.productionId !== productionId ? owner : null;
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const reload = useCallback(async () => {
    try {
      const v = await window.cascade.openModel3d(productionId);
      // During a request the transcript here is the live one, built from its events (the tab stays mounted when
      // hidden); the saved copy would end the reply being streamed and start the rest in a second bubble.
      setDisplay((prev) => (v.busy && prev.length > 0 ? prev : clearStreaming(v.display)));
      setCosts(v.costs);
      setBusy(v.busy);
      setModels(v.models);
      setServers(v.servers);
      setMediaBase(v.mediaBase);
      setWork(v.work);
      setMode(v.mode);
      setTripo(v.tripo);
      setExternal(v.external);
      setOwner(v.owner);
      setLoaded(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [productionId]);

  // Read everything again whenever the tab is shown: servers connect in the background.
  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);

  useEffect(
    () =>
      window.cascade.onModel3dEvent((event) => {
        // Another production's chat and gallery are not this suite's.
        if ("productionId" in event && event.productionId !== productionId) return;
        switch (event.type) {
          case "agent":
            setDisplay((prev) => applyEvent(prev, event.event));
            break;
          case "busy":
            setBusy(event.busy);
            setOwner(event.owner);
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
          case "tripo":
            setTripo(event.tripo);
            break;
          case "external":
            setExternal(event.external);
            break;
        }
      }),
    [reload, productionId]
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
    void window.cascade.sendModel3d(productionId, t, sent).then((started) => {
      if (!started) void reload();
    });
  };

  const newChat = async (): Promise<void> => {
    const ok = await confirmDestructive({ title: "Start a new chat?", body: "The conversation is cleared. The models stay in the gallery and in the folder.", confirmLabel: "New chat", danger: false });
    if (!ok) return;
    try {
      const v = await window.cascade.clearModel3d(productionId);
      setDisplay(v.display);
      setCosts(v.costs);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const switchMode = async (next: Model3dMode): Promise<void> => {
    if (next === mode) return;
    setMode(next);
    try {
      const v = await window.cascade.setModel3dMode(productionId, next);
      setMode(v.mode);
      setTripo(v.tripo);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const signIn = async (): Promise<void> => {
    setTripo({ state: "signing-in" });
    setTripo(await window.cascade.signInTripo());
  };
  const signOut = async (): Promise<void> => {
    const ok = await confirmDestructive({ title: "Sign out of Tripo?", body: "Cascade forgets your Tripo sign-in on this computer. The models stay in the gallery.", confirmLabel: "Sign out", danger: false });
    if (!ok) return;
    try {
      setTripo(await window.cascade.signOutTripo());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const formaReady = servers.some((s) => s.connected);
  const tripoReady = tripo.state === "connected" || tripo.state === "signed-in" || tripo.state === "connecting";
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
          <SegmentedToggle className="m3-mode" ariaLabel="How the 3D Assistant models" testId="model3d-mode" choices={MODES} active={mode} disabled={busy} onSelect={(m) => void switchMode(m)} />
          <button className="m3-link" onClick={() => void newChat()} disabled={busy || display.length === 0}>
            New chat
          </button>
        </header>
        {elsewhere && (
          <div className="m3-external" data-testid="model3d-elsewhere" role="status">
            <strong>3D Suite is working for {elsewhere.productionName}</strong>
            <span className="m3-external-line">One request runs at a time. This chat can send when it is done.</span>
            <button className="m3-link" onClick={() => window.cascade.stopModel3d()} title={`Stop the request of ${elsewhere.productionName}`}>
              Stop
            </button>
          </div>
        )}
        {external && !elsewhere && (
          <div className="m3-external" data-testid="model3d-external" role="status">
            <strong>Working for {external.from}</strong>
            <span className="m3-external-line" title={`In ${external.mode === "tripo" ? "Tripo" : "Forma"} mode, in a context of its own: this chat does not show it.`}>
              {external.line}
            </span>
            <button className="m3-link" onClick={() => window.cascade.stopModel3d()} title="Stop the model the Mograph Assistant asked for">
              Stop
            </button>
          </div>
        )}
        {display.length === 0 ? (
          <div className="m3-empty">
            <h3>Describe a 3D model</h3>
            {mode === "tripo" ? (
              <p>Tripo Studio makes the model from your words or a picture and textures it; it can also rig, animate, remesh or export it. The .glb and a preview picture land in the gallery on the right. Each job spends your Tripo Studio credits.</p>
            ) : (
              <p>The assistant models it with Forma, checks that it is a closed, valid solid, then has Tripo paint a texture on it. Name Tripo for anything else: a model from a picture, a character, rigging or animation. Tripo jobs spend your Tripo Studio credits. The .glb and a preview picture land in the gallery on the right.</p>
            )}
            <p className="m3-dim">Use a preview as a storyboard reference or start frame; open the .glb in Blender or add it to a Mograph project. The Mograph Assistant can ask for models too: they land in the same gallery.</p>
            <div className="m3-examples">
              {EXAMPLES[mode].map((ex) => (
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
            placeholder={elsewhere ? `3D Suite is working for ${elsewhere.productionName}…` : external ? `The assistant is working for ${external.from}…` : busy ? "The assistant is working…" : "Describe a model, or a change to one"}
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
            {mode === "forma" && loaded && servers.length === 0 && "No 3D tools switched on"}
            {mode === "forma" &&
              servers.map((s) => (
                <span key={s.name} className={"m3-server" + (s.connected ? " on" : "")} title={s.error ?? (s.connected ? `${s.toolCount} tools` : "not connected yet")}>
                  {s.name} · {s.connected ? `${s.toolCount} tools` : s.error ? "error" : "starting"}
                </span>
              ))}
            <span className={"m3-server" + (tripo.state === "connected" ? " on" : "")} data-testid="model3d-tripo" title={"message" in tripo && tripo.message ? tripo.message : "Tripo Studio, with your own Tripo account"}>
              tripo · {tripoWords(tripo)}
            </span>
          </span>
          {(tripo.state === "connected" || tripo.state === "signed-in") && (
            <button className="m3-link" onClick={() => void signOut()} disabled={busy} title="Forget the Tripo sign-in on this computer">
              Sign out of Tripo
            </button>
          )}
          <button className="m3-link" onClick={() => void window.cascade.openModel3dFolder(productionId)} title={work}>
            Open folder
          </button>
        </header>
        {loaded && mode === "forma" && !formaReady && (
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
        {loaded && !tripoReady && (mode === "tripo" || formaReady) && (
          <div className="m3-setup" data-testid="model3d-tripo-setup">
            {tripo.state === "signing-in" ? (
              <>
                <p>Waiting for the browser: sign in to Tripo there, then come back. Nothing else to set up.</p>
                <button onClick={() => window.cascade.cancelTripoSignIn()}>Cancel</button>
              </>
            ) : (
              <>
                <p>
                  {mode === "tripo" ? "Tripo makes the models and their textures, rigs and animation." : "Tripo textures Forma's models, and makes, rigs or animates a model when you ask for Tripo."} Sign in with your Tripo Studio account (jobs spend its credits); there is
                  nothing to install.
                  {"message" in tripo && tripo.message && <span className="m3-setup-note">{tripo.message}</span>}
                </p>
                <button className="primary" onClick={() => void signIn()} data-testid="model3d-tripo-signin">
                  Sign in to Tripo
                </button>
              </>
            )}
          </div>
        )}
        {chosen && (
          <div className="m3-detail" data-testid="model3d-detail">
            {chosen.preview ? <img className="m3-detail-img" src={fileUrl(mediaBase, chosen.preview, chosen.mtimeMs)} alt={`Preview of ${chosen.stem}`} /> : <div className="m3-noimg">No preview</div>}
            <div className="m3-detail-side">
              <strong>{chosen.stem}</strong>
              {chosen.made && (
                <span className="m3-dim" data-testid="model3d-made">
                  Made by {madeByWords(chosen.made)}
                  {chosen.made.for ? `, asked for by the Mograph Assistant for “${chosen.made.for.projectName}”` : ""}
                  {chosen.made.at ? `, ${new Date(chosen.made.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : ""}
                </span>
              )}
              <ul className="m3-files">
                {chosen.files.map((f) => (
                  <li key={f.name}>
                    <button className="m3-link" onClick={() => void window.cascade.revealModel3dFile(productionId, f.name)} title="Show in folder">
                      {f.name}
                    </button>
                    <span className="m3-dim">{fileSize(f.bytes)}</span>
                  </li>
                ))}
              </ul>
              <ToMograph key={`to-mograph:${chosen.stem}`} model={chosen} productionId={productionId} />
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
                {m.made && <MadeChips made={m.made} />}
                <span className="m3-card-files">{m.files.map((f) => f.ext).join(" · ")}</span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
