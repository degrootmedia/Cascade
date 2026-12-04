/**
 * Entry of the stage page (mograph-stage.html). Exposes the stage two ways:
 * `window.__mographStage` for the recorder's hidden window, and a postMessage
 * bridge for the editor's iframe. Three.js is loaded only when a spec has 3D
 * elements.
 */
import { createStage, type StageApi, type StageReply, type StageRequest } from "./stage.js";

const host = document.getElementById("stage") as HTMLElement;
// A dynamic import, so three.js is its own file and only a 3D spec fetches it.
const stage = createStage(document, host, (el, spec, density, assetUrl, quality) => import("./render3d.js").then((m) => m.createStage3d(el, spec, density, assetUrl, quality)));

(window as unknown as { __mographStage: StageApi }).__mographStage = stage;

window.addEventListener("message", (ev: MessageEvent) => {
  if (ev.source !== window.parent) return;
  const msg = ev.data as StageRequest;
  if (!msg || msg.mograph !== true || typeof msg.cmd !== "string") return;
  const fn = (stage as unknown as Record<string, (...a: unknown[]) => unknown>)[msg.cmd];
  const reply = (r: StageReply) => window.parent.postMessage(r, "*");
  if (typeof fn !== "function") return reply({ mograph: true, id: msg.id, error: `Unknown stage command ${msg.cmd}` });
  Promise.resolve()
    .then(() => fn(...(msg.args ?? [])))
    .then((result) => reply({ mograph: true, id: msg.id, result }))
    .catch((e: unknown) => reply({ mograph: true, id: msg.id, error: e instanceof Error ? e.message : String(e) }));
});

if (window.parent !== window) window.parent.postMessage({ mograph: true, event: "ready" } satisfies StageReply, "*");
