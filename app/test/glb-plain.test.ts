/**
 * glb-plain.ts's box and fit (2026-12-06, a gap found by review): Tripo's real files store positions quantized
 * (KHR_mesh_quantization: normalized integers, scaled back by a node), which the Meshopt fixture does not, so the
 * normalized-accessor and node-transform paths are tested here on their own.
 */
import { describe, expect, it } from "vitest";
import { fitTo, glbBounds } from "../src/main/model3d/glb-plain.js";

/** A .glb of only a JSON chunk (the box is read from the accessors' min/max, no buffer needed). */
function glb(json: object): Buffer {
  let text = JSON.stringify(json);
  while (text.length % 4) text += " ";
  const body = Buffer.from(text, "utf8");
  const head = Buffer.alloc(20);
  head.write("glTF", 0, "latin1");
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + body.length, 8);
  head.writeUInt32LE(body.length, 12);
  head.write("JSON", 16, "latin1");
  return Buffer.concat([head, body]);
}

const close = (got: number[], want: number[]): void => got.forEach((v, k) => expect(v).toBeCloseTo(want[k], 5));

describe("glbBounds", () => {
  it("reads quantized positions (normalized shorts and bytes) through a node's rotation, scale and translation", () => {
    // gltfpack's shape: positions as normalized SHORT in -1..1, the size on a node's scale.
    const file = glb({
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        // 90 degrees about Y: x -> -z, z -> x. Then scale 0.5, then moved up by 2.
        { rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [0.5, 0.5, 0.5], translation: [0, 2, 0], children: [1] },
        { mesh: 0 },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }, { attributes: { POSITION: 1 } }] }],
      accessors: [
        // x 0..1, y -0.5..0.5, z -1..0 (as SHORT / 32767)
        { componentType: 5122, normalized: true, type: "VEC3", count: 8, min: [0, -16383.5, -32767], max: [32767, 16383.5, 0] },
        // A second part, unsigned BYTE / 255: 0..1 on each axis.
        { componentType: 5121, normalized: true, type: "VEC3", count: 8, min: [0, 0, 0], max: [255, 255, 255] },
      ],
    });
    const b = glbBounds(file)!;
    // Local box: x -0..1, y -0.5..1, z -1..1. Rotated: x' = z, z' = -x -> x' -1..1, z' -1..0. Scaled 0.5, up 2.
    close(b.min, [-0.5, 1.75, -0.5]);
    close(b.max, [0.5, 2.5, 0]);
  });

  it("follows a node's matrix and nested children", () => {
    const file = glb({
      asset: { version: "2.0" },
      scenes: [{ nodes: [0] }],
      nodes: [{ matrix: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 0, 0, 1], children: [1] }, { translation: [0, 0, 3], mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ componentType: 5126, type: "VEC3", count: 8, min: [-1, -1, -1], max: [1, 1, 1] }],
    });
    const b = glbBounds(file)!;
    close(b.min, [-1, -2, 4]);
    close(b.max, [3, 2, 8]);
  });
});

describe("fitTo", () => {
  it("puts a quantized model's box onto the target box (even scale, centred), above the scene's own roots", () => {
    const file = glb({
      asset: { version: "2.0" },
      scenes: [{ nodes: [0] }],
      nodes: [{ scale: [0.5, 0.5, 0.5], mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ componentType: 5122, normalized: true, type: "VEC3", count: 8, min: [-32767, -32767, -32767], max: [32767, 32767, 32767] }],
    });
    const target = { min: [0.1, 0, -0.2] as [number, number, number], max: [0.5, 0.4, 0.2] as [number, number, number] };
    const b = glbBounds(fitTo(file, target))!;
    close(b.min, target.min);
    close(b.max, target.max);
  });
});
