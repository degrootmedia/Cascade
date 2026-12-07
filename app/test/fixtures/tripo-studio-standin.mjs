/**
 * Tripo Studio's MCP tools for the Tripo stand-in (tripo-standin.mjs): `const studio = await tripoStudio();
 * startTripoStandin({ tools: studio.tools, extra: studio.extra })`.
 *
 * It lists all 39 of the live server's tools with their own names, descriptions and input schemas (tripo-tools.json,
 * read from msapi.tripo3d.ai/mcp on 2026-12-06), and answers as the live server does:
 *   - upload grants (model: glb/fbx/obj/stl up to 100 MiB; picture: png/jpeg/webp up to 20 MiB) with a signed PUT
 *     link on this server (`/s3/...`) that insists on the grant's required headers and the declared size;
 *   - every job answers `{ task, operation, idempotency_key }` at once, with the status "submit"; one idempotency key
 *     (per creating tool) is one job: asking again returns the first task, whatever it became;
 *   - model jobs are read with `tripo_get_model_task`, picture jobs with `tripo_get_image_task`: "submit" until read
 *     `jobPolls` times, then "success" (or "fail" with `failJobs`; never ends with `hold`). On success a model task
 *     names `model_ids`, a motion task `motion_id`, an export `export_id`, a retarget `retarget_result`; a picture task
 *     `image_ids`;
 *   - what Tripo makes or textures is Meshopt-compressed and one unit across (textured-glb.mjs `tripoStyleGlb`); a
 *     Smart Mesh or quad model's own file is an .fbx (a stand-in's bytes), which only `tripo_export_model` makes a .glb;
 *     an import keeps the upload's bytes; an export that bakes animations gives a .glb with that clip;
 *   - pictures Tripo made (multiview views, upscales, splits) are not "backed by an upload": a job that takes a
 *     picture refuses their image_id (`invalid_asset`), as the live server's instructions say;
 *   - the asset, motion and export reads give signed links (`/files/...?sig=secret`); the lists carry links too;
 *   - `tripo_cancel_model_task` ends a model job as "cancel".
 *
 * Everything is recorded on `studio` (uploads, tasks, models, images, motions, exports, cancelled, downloads).
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { animatedCubeGlb, checker, tripoStyleGlb } from "./textured-glb.mjs";

/** The live server's tool list (names, descriptions, input schemas, annotations). */
export const TRIPO_TOOL_LIST = JSON.parse(fs.readFileSync(new URL("./tripo-tools.json", import.meta.url), "utf8"));

/** A 1 x 1 lossless WebP (the smallest valid one), Tripo's preview format. */
export const TINY_WEBP = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
/** What a quad model's own file is here (Tripo's is an .fbx; Cascade never opens one). */
export const STANDIN_FBX = Buffer.from("Kaydara FBX Binary  \u0000 stand-in", "latin1");
/** The motion presets the stand-in lists. */
export const PRESETS = [
  { motion_id: "preset:biped:walk", title: "Walk", topology: "biped", action_type: "locomotion" },
  { motion_id: "preset:biped:wave", title: "Wave", topology: "biped", action_type: "gesture" },
  { motion_id: "preset:quadruped:trot", title: "Trot", topology: "quadruped", action_type: "locomotion" },
];

const VIEWS = ["front", "left", "right", "back"];

export async function tripoStudio(opts = {}) {
  const made = await tripoStyleGlb();
  const studio = {
    /** object key -> { kind, declared, type?, bytes?, headers? } */
    uploads: new Map(),
    /** task id -> { tool, type, kind: "model" | "image", status, polls, args, out, created } */
    tasks: new Map(),
    /** model id -> { glb, native: "glb" | "fbx", preview, from, parts, rigged, animations: [{ task_id, clip }] } */
    models: new Map(),
    /** image id -> { bytes, result_key, uploaded } */
    images: new Map(),
    /** motion id -> { title, action_type } */
    motions: new Map(),
    /** export id -> { format, file_name, bytes, source_model_id } */
    exports: new Map(),
    /** "<tool>:<key>" -> task id */
    keys: new Map(),
    cancelled: [],
    downloads: [],
    /** Reads of a running job before it succeeds. */
    jobPolls: opts.jobPolls ?? 1,
    failJobs: false,
    hold: false,
    /** The preview Tripo renders (a WebP), and the model it makes or paints. */
    preview: opts.preview ?? TINY_WEBP,
    made,
  };
  const answer = (sc) => ({ content: [{ type: "text", text: JSON.stringify(sc) }], structuredContent: sc });
  const refuse = (code, message) => ({ content: [{ type: "text", text: JSON.stringify({ error: { code, message } }) }], isError: true });
  const exp = () => new Date(Date.now() + 86_400_000).toISOString();

  const taskView = (id) => {
    const t = studio.tasks.get(id);
    const done = t.status === "success";
    if (t.kind === "image") return { task_id: id, status: t.status, task_type: t.type, image_ids: done ? t.out.images : null, create_time: t.created, update_time: t.created, finish_time: done ? t.created : "" };
    return {
      task_id: id,
      status: t.status,
      task_type: t.type,
      model_family: t.args.family ?? "",
      model_version: t.args.model_version ?? "",
      model_ids: done && t.out.model ? [t.out.model] : null,
      ...(done && t.out.motion ? { motion_id: t.out.motion } : {}),
      ...(done && t.out.export ? { export_id: t.out.export } : {}),
      ...(t.out.retarget ? { retarget_result: done ? { model_id: t.out.retarget.model, animation_clip: t.out.retarget.clip, download_url: `${t.out.retarget.base}/files/clip-${id}.fbx?sig=secret`, expires_at: exp() } : null } : {}),
      create_time: t.created,
      update_time: t.created,
      finish_time: done ? t.created : "",
    };
  };
  /** One job per idempotency key of a creating tool: `out()` makes what it delivers (shown once it succeeds). */
  function submit(tool, type, kind, args, out) {
    const key = args.idempotency_key;
    if (!key) return refuse("invalid_argument", "idempotency_key is required");
    const known = studio.keys.get(`${tool}:${key}`);
    if (known) return answer({ task: taskView(known), operation: tool, idempotency_key: key });
    const id = randomUUID();
    studio.tasks.set(id, { tool, type, kind, status: "submit", polls: 0, args, out: out(id), created: new Date().toISOString() });
    studio.keys.set(`${tool}:${key}`, id);
    return answer({ task: taskView(id), operation: tool, idempotency_key: key });
  }
  const newModel = (m) => {
    const id = randomUUID();
    studio.models.set(id, { native: "glb", preview: studio.preview, parts: [], rigged: false, animations: [], ...m });
    return id;
  };
  const newImage = (result_key, bytes = checker()) => {
    const id = randomUUID();
    studio.images.set(id, { bytes, result_key, uploaded: false });
    return id;
  };

  const grant = (base, kind, declared, type) => {
    const key = `${kind}/${randomUUID()}`;
    studio.uploads.set(key, { kind, declared, type });
    return answer({ upload_grant: { object_key: key, upload_url: `${base}/s3/${key}?X-Amz-Signature=secret`, required_headers: { "If-None-Match": "*", "X-Amz-Meta-Owner-User-Id": "user-1" }, expire_time: new Date(Date.now() + 900_000).toISOString() } });
  };
  const uploaded = (key, kind) => {
    const u = studio.uploads.get(key);
    return u && u.kind === kind && u.bytes ? u : null;
  };
  /** A picture argument: an uploaded object key, or the image id of an uploaded picture (never one Tripo made). */
  const picture = (ref) => {
    if (!ref) return null;
    const u = uploaded(ref, "picture");
    if (u) return u.bytes;
    const img = studio.images.get(ref);
    return img?.uploaded ? img.bytes : null;
  };
  const given = (args, names) => names.filter((n) => args[n] !== undefined && args[n] !== "");
  const source = (args) => studio.models.get(args.source_model_id);

  /** A model job on an owned model: `check(model)` says why not, `out(model)` what it makes. */
  const onModel = (tool, type, check, out) => async (a) => {
    const m = source(a);
    if (!m) return refuse("not_found", "source_model_id not found");
    const no = check?.(m, a);
    if (no) return refuse("failed_precondition", no);
    return submit(tool, type, "model", a, () => ({ model: newModel({ glb: studio.made, from: type, ...out?.(m, a) }) }));
  };
  /** A generation: HD gives a .glb, Smart Mesh (and quads) an .fbx. */
  const generation = (a) => ({ glb: studio.made, native: a.family === "smart_mesh" || a.quad === true ? "fbx" : "glb" });
  const needsGeneration = (a) => (!a.family || !a.model_version || typeof a.texture !== "boolean" ? "family, model_version and texture are required" : null);
  /** A picture job: `n` pictures (or the four views). */
  const pictureJob = (tool, type, ref, keys) => async (a) => {
    const refs = given(a, ref);
    if (refs.length !== 1) return refuse("invalid_argument", `supply exactly one of ${ref.join(", ")}`);
    if (!picture(a[refs[0]])) return refuse("invalid_asset", `${refs[0]} is not an uploaded picture of this account`);
    return submit(tool, type, "image", a, () => ({ images: keys.map((k) => newImage(k)) }));
  };
  const list = (key, items) => async (a) => answer({ [key]: items().slice(0, a.page_size ?? 20), next_page_token: "" });

  const run = {
    tripo_create_model_upload_grant: async (a, { base }) => (a.size_bytes >= 1 && a.size_bytes <= 104857600 ? grant(base, "model", a.size_bytes) : refuse("invalid_argument", "size_bytes out of range")),
    tripo_create_image_upload_grant: async (a, { base }) => (a.size_bytes >= 1 && a.size_bytes <= 20971520 ? grant(base, "picture", a.size_bytes, a.content_type) : refuse("invalid_argument", "size_bytes out of range")),
    tripo_import_model: async (a) => {
      const u = uploaded(a.resource_key, "model");
      if (!u) return refuse("invalid_asset", "resource_key was not uploaded");
      return submit("tripo_import_model", "import_model", "model", a, () => ({ model: newModel({ glb: u.bytes, from: "import" }) }));
    },
    tripo_text_to_model: async (a) => {
      const no = needsGeneration(a) ?? (!a.prompt_text ? "prompt_text is required" : null);
      return no ? refuse("invalid_argument", no) : submit("tripo_text_to_model", "text_to_model", "model", a, () => ({ model: newModel({ ...generation(a), from: "text" }) }));
    },
    tripo_image_to_model: async (a) => {
      const no = needsGeneration(a);
      if (no) return refuse("invalid_argument", no);
      if (given(a, ["image_key", "image_id"]).length !== 1) return refuse("invalid_argument", "supply exactly one of image_key, image_id");
      if (!picture(a.image_key ?? a.image_id)) return refuse("invalid_asset", "the picture is not an uploaded picture of this account");
      return submit("tripo_image_to_model", "image_to_model", "model", a, () => ({ model: newModel({ ...generation(a), from: "image" }) }));
    },
    tripo_multiview_to_model: async (a) => {
      const no = needsGeneration(a);
      if (no) return refuse("invalid_argument", no);
      const views = given(a, VIEWS);
      if (!a.front || views.length < 2) return refuse("invalid_argument", "front and at least one other view are required");
      if (views.some((v) => !picture(a[v]))) return refuse("invalid_asset", "every view must be an uploaded picture (re-upload a generated view)");
      return submit("tripo_multiview_to_model", "multiview_to_model", "model", a, () => ({ model: newModel({ ...generation(a), from: "multiview" }) }));
    },
    tripo_texture_model: async (a) => {
      const m = source(a);
      if (!m) return refuse("not_found", "source_model_id not found");
      if (given(a, ["prompt_text", "image_key", "image_id", "images"]).length !== 1) return refuse("invalid_argument", "provide exactly one of prompt_text, image_id, image_key, or images");
      if ((a.image_key || a.image_id) && !picture(a.image_key ?? a.image_id)) return refuse("invalid_asset", "the picture is not an uploaded picture of this account");
      if (a.images && (!a.images.front || Object.values(a.images).some((v) => !picture(v)))) return refuse("invalid_asset", "views must be uploaded pictures, front among them");
      if (a.style_image_key && !picture(a.style_image_key)) return refuse("invalid_asset", "style_image_key was not uploaded");
      if (typeof a.delight !== "boolean" || !a.texture_quality) return refuse("invalid_argument", "delight and texture_quality are required");
      return submit("tripo_texture_model", "texture", "model", a, () => ({ model: newModel({ glb: studio.made, from: "texture" }) }));
    },
    tripo_generate_pbr: onModel("tripo_generate_pbr", "pbr"),
    tripo_texture_upscale: onModel("tripo_texture_upscale", "texture_upscale", (_m, a) => (a.texture_quality === "detailed" || a.texture_quality === "extreme" ? null : "texture_quality must be detailed or extreme")),
    tripo_uv_unwrap: onModel("tripo_uv_unwrap", "uv_unwrap"),
    tripo_copy_model: onModel("tripo_copy_model", "copy_model", null, (m) => ({ ...m })),
    tripo_remesh_model: onModel("tripo_remesh_model", "remesh_model", (m, a) => (m.from === "texture" ? "textured models are rejected; use tripo_smart_low_poly_model" : typeof a.quad !== "boolean" || !a.face_limit ? "face_limit and quad are required" : null), (_m, a) => ({ native: a.quad ? "fbx" : "glb" })),
    tripo_segment_model: onModel("tripo_segment_model", "segment_model", (_m, a) => (a.segmentation_granularity ? null : "segmentation_granularity is required"), () => ({ parts: ["body", "lid"] })),
    tripo_complete_model: onModel("tripo_complete_model", "complete_model", (m) => (m.parts.length ? null : "the model is not segmented"), (m) => ({ parts: m.parts })),
    tripo_smart_low_poly_model: onModel("tripo_smart_low_poly_model", "smart_low_poly_model", (m, a) => (!Array.isArray(a.part_names) || !a.part_names.length || a.part_names.some((p) => !m.parts.includes(p)) ? "part_names must belong to the source" : null), (_m, a) => ({ native: a.quad ? "fbx" : "glb" })),
    tripo_rig_model: onModel("tripo_rig_model", "rig_model", (m, a) => (m.rigged ? "the model is already rigged" : !a.topology ? "topology is required" : null), () => ({ rigged: true })),
    tripo_retarget_model: async (a, { base }) => {
      const m = source(a);
      if (!m) return refuse("not_found", "source_model_id not found");
      if (!m.rigged) return refuse("failed_precondition", "retargeting needs a rigged model");
      const known = a.motion_source === "preset" ? PRESETS.find((p) => p.motion_id === a.motion_id) : a.motion_source === "user_generated" ? studio.motions.get(a.motion_id) : null;
      if (!known) return refuse("not_found", "motion_id not found");
      return submit("tripo_retarget_model", "retarget_model", "model", a, (task) => {
        const clip = `${known.title.toLowerCase().replace(/\s+/g, "-")}.fbx`;
        m.animations.push({ task_id: task, clip });
        return { retarget: { model: a.source_model_id, clip, base } };
      });
    },
    tripo_text_to_motion: async (a) => {
      if (!Array.isArray(a.segments) || a.segments.length < 1 || a.segments.length > 5) return refuse("invalid_argument", "1 to 5 segments");
      return submit("tripo_text_to_motion", "text_to_motion", "model", a, () => {
        const id = randomUUID();
        studio.motions.set(id, { title: String(a.segments[0].prompt).slice(0, 40), action_type: "custom" });
        return { motion: id };
      });
    },
    tripo_export_model: async (a) => {
      const m = source(a);
      if (!m) return refuse("not_found", "source_model_id not found");
      const clips = a.animations ?? [];
      const unknown = clips.find((t) => !m.animations.some((x) => x.task_id === t));
      if (unknown) return refuse("invalid_argument", `animation ${unknown} is not attached to this model`);
      return submit("tripo_export_model", "export_model", "model", a, () => {
        const id = randomUUID();
        const clip = clips.length ? m.animations.find((x) => x.task_id === clips[0]).clip.replace(/\.fbx$/, "") : null;
        const bytes = a.format === "glb" ? (clip ? animatedCubeGlb({ clip }) : m.glb) : a.format === "fbx" ? STANDIN_FBX : Buffer.from(`${a.format} stand-in`);
        studio.exports.set(id, { format: a.format, file_name: `${a.name ?? "model"}.${a.format}`, bytes, source_model_id: a.source_model_id });
        return { export: id };
      });
    },
    tripo_generate_multiview_images: pictureJob("tripo_generate_multiview_images", "generate_multiview_images", ["image_key", "image_id"], VIEWS),
    tripo_upscale_image: pictureJob("tripo_upscale_image", "upscale_image", ["resource_key", "image_id"], [""]),
    tripo_split_image: pictureJob("tripo_split_image", "split_image", ["resource_key", "image_id"], ["", ""]),

    tripo_get_model_task: async (a) => read(a.task_id, "model"),
    tripo_get_image_task: async (a) => read(a.task_id, "image"),
    tripo_get_model_task_progress: async (a) => (studio.tasks.get(a.task_id)?.kind === "model" ? answer({ task: taskView(a.task_id) }) : refuse("not_found", "task not found")),
    tripo_get_model_task_by_idempotency_key: async (a) => byKey(a, "model"),
    tripo_get_image_task_by_idempotency_key: async (a) => byKey(a, "image"),
    tripo_get_model_asset: async (a, { base }) => {
      const m = studio.models.get(a.model_id);
      if (!m) return refuse("not_found", "model not found");
      return answer({
        model: { model_id: a.model_id, model_url: `${base}/files/${a.model_id}.${m.native}?sig=secret`, model_expires_at: exp(), image_url: `${base}/files/${a.model_id}.webp?sig=secret`, image_expires_at: exp(), model_version: "default", risk_level: "normal", source_task_id: "", source_task_type: m.from, create_time: new Date().toISOString() },
        parts_known: m.parts.length > 0,
        part_names: m.parts,
        animations: m.animations.map((x) => ({ task_id: x.task_id, animation_clip: x.clip, download_url: `${base}/files/clip-${x.task_id}.fbx?sig=secret`, expires_at: exp() })),
        animations_truncated: false,
      });
    },
    tripo_get_image_asset: async (a, { base }) => {
      const img = studio.images.get(a.image_id);
      if (!img) return refuse("not_found", "image not found");
      return answer({ image: { image_id: a.image_id, result_key: img.result_key, download_url: `${base}/files/img-${a.image_id}.png?sig=secret`, expires_at: exp(), preview_url: `${base}/files/img-${a.image_id}.png?sig=secret&preview=1`, preview_expires_at: exp(), format: "png", width: 64, height: 64, byte_size: img.bytes.length } });
    },
    tripo_get_motion_asset: async (a, { base }) => {
      const m = studio.motions.get(a.motion_id);
      if (!m) return refuse("not_found", "motion not found");
      return answer({ motion: { motion_id: a.motion_id, title: m.title, action_type: m.action_type, download_url: `${base}/files/motion-${a.motion_id}.fbx?sig=secret`, expires_at: exp(), preview_url: `${base}/files/motion-${a.motion_id}.mp4?sig=secret`, preview_expires_at: exp() } });
    },
    tripo_get_model_export: async (a, { base }) => {
      const x = studio.exports.get(a.export_id);
      if (!x) return refuse("not_found", "export not found");
      return answer({ export: { export_id: a.export_id, format: x.format, file_name: x.file_name, source_model_id: x.source_model_id, download_url: `${base}/files/export-${a.export_id}.${x.format}?sig=secret`, expires_at: exp() } });
    },
    tripo_list_model_assets: async (a, { base }) => answer({ models: [...studio.models.keys()].slice(0, a.page_size ?? 20).map((id) => ({ model_id: id, model_url: `${base}/files/${id}.glb?sig=secret`, image_url: `${base}/files/${id}.webp?sig=secret` })), next_page_token: "" }),
    tripo_list_image_assets: list("images", () => [...studio.images.keys()].map((id) => ({ image_id: id, result_key: studio.images.get(id).result_key }))),
    tripo_list_motion_assets: list("motions", () => [...studio.motions.entries()].map(([id, m]) => ({ motion_id: id, ...m }))),
    tripo_list_motion_presets: async (a) => answer({ motions: PRESETS.filter((p) => !a.topology || p.topology === a.topology), next_page_token: "" }),
    tripo_list_model_tasks: list("tasks", () => [...studio.tasks.keys()].filter((id) => studio.tasks.get(id).kind === "model").map(taskView)),
    tripo_list_active_model_tasks: list("tasks", () => [...studio.tasks.keys()].filter((id) => studio.tasks.get(id).kind === "model" && studio.tasks.get(id).status === "submit").map(taskView)),
    tripo_list_model_exports: list("exports", () => [...studio.exports.entries()].map(([id, x]) => ({ export_id: id, format: x.format, file_name: x.file_name, source_model_id: x.source_model_id }))),
    tripo_cancel_model_task: async (a) => {
      const t = studio.tasks.get(a.task_id);
      if (!t || t.kind !== "model") return refuse("not_found", "task not found");
      if (t.status === "submit") t.status = "cancel";
      studio.cancelled.push(a.task_id);
      return answer({ task: taskView(a.task_id), operation: "tripo_cancel_model_task", idempotency_key: "" });
    },
  };

  function read(id, kind) {
    const t = studio.tasks.get(id);
    if (!t || t.kind !== kind) return refuse("not_found", "task not found");
    if (t.status === "submit") {
      t.polls += 1;
      if (!studio.hold && t.polls >= studio.jobPolls) t.status = studio.failJobs ? "fail" : "success";
    }
    return answer({ task: taskView(id) });
  }
  function byKey(a, kind) {
    const id = studio.keys.get(`${a.creation_tool}:${a.idempotency_key}`);
    return answer(id && studio.tasks.get(id).kind === kind ? { found: true, task: taskView(id), admission_unconfirmed: false } : { found: false, task: null, admission_unconfirmed: false });
  }

  const tools = Object.fromEntries(
    TRIPO_TOOL_LIST.map((t) => [t.name, { description: t.description, inputSchema: t.inputSchema, annotations: t.annotations, run: run[t.name] ?? (async () => refuse("unimplemented", `${t.name} is not in the stand-in`)) }])
  );

  /** The signed upload and download links (S3 and the CDN, for the real server). */
  async function extra(req, res, url) {
    if (req.method === "PUT" && url.pathname.startsWith("/s3/")) {
      const key = decodeURIComponent(url.pathname.slice(4));
      const u = studio.uploads.get(key);
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const bytes = Buffer.concat(chunks);
      const ok = u && req.headers["if-none-match"] === "*" && req.headers["x-amz-meta-owner-user-id"] === "user-1" && bytes.length === u.declared;
      if (ok) {
        u.bytes = bytes;
        u.headers = { "content-type": req.headers["content-type"] };
      }
      res.writeHead(ok ? 200 : 403).end();
      return true;
    }
    if (req.method !== "GET" || !url.pathname.startsWith("/files/")) return false;
    const name = url.pathname.slice(7);
    const send = (bytes) => {
      if (!bytes || url.searchParams.get("sig") !== "secret") res.writeHead(403).end();
      else {
        studio.downloads.push(name);
        res.writeHead(200, { "content-type": "binary/octet-stream" }).end(bytes);
      }
      return true;
    };
    let m;
    if ((m = /^img-([^.]+)\.png$/.exec(name))) return send(studio.images.get(m[1])?.bytes);
    if ((m = /^export-([^.]+)\.\w+$/.exec(name))) return send(studio.exports.get(m[1])?.bytes);
    if ((m = /^([^.]+)\.(glb|fbx|webp)$/.exec(name))) {
      const model = studio.models.get(m[1]);
      if (!model) return send(null);
      return send(m[2] === "webp" ? model.preview : m[2] === model.native ? (m[2] === "fbx" ? STANDIN_FBX : model.glb) : null);
    }
    return send(null);
  }

  return { studio, tools, extra };
}
