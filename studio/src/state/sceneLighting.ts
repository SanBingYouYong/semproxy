import type { Light, Mesh, Object3D } from "three";

/**
 * Where the viewport's light comes from once a produced model is on screen.
 *
 * A model can bring lights of its own — the office scene's brief asked for
 * "warm lighting from the lamp only", and the agent built exactly that, with a
 * zero-strength world. Drawing it under the viewport's studio rig as well adds
 * the very fill the brief ruled out. **Studio** is the neutral inspection view:
 * the rig, with the model's lights switched off. **Model** is what the agent
 * lit: its own lights, with the rig turned down to a faint fill.
 *
 * The fill is there because a rasterizer has no bounce light. In the agent's
 * Cycles renders the walls are lit almost entirely by light bouncing off the
 * floor and desk; with direct light alone they come out black, which reads as
 * a broken scene rather than a dim one.
 */
export type SceneLighting = "studio" | "model";

export interface SceneLightingOption {
  id: SceneLighting;
  label: string;
  /** Shown as the control's tooltip. */
  hint: string;
}

export const SCENE_LIGHTINGS: SceneLightingOption[] = [
  {
    id: "model",
    label: "Model",
    hint: "The model's own lights, with a faint fill standing in for bounce light",
  },
  {
    id: "studio",
    label: "Studio",
    hint: "The viewport's neutral studio lights; the model's own are switched off",
  },
];

export const DEFAULT_SCENE_LIGHTING: SceneLighting = "model";

/** How much of the studio rig's ambient and sky light stays on as fill under Model. */
export const MODEL_LIGHTING_FILL = 0.15;

export function findSceneLighting(id: string | null | undefined) {
  return SCENE_LIGHTINGS.find((option) => option.id === id) ?? null;
}

/**
 * The luminous efficacy Blender's glTF exporter converts watts with.
 *
 * Its default lighting mode, "Standard", writes KHR_lights_punctual in
 * photometric units: a point or spot light of P watts becomes
 * P / 4π × 683 candela, a sun of S W/m² becomes S × 683 lux. three's GLTFLoader
 * copies that number straight into `light.intensity`, and three has no
 * photometric exposure — an intensity of 1 already lights a white surface to
 * about white. So every light an agent exports from Blender arrives 683 times
 * brighter than it rendered in Cycles, and the scene simply burns out. Dividing
 * the factor back out gives the radiometric intensity Cycles itself used, which
 * three's shading then matches for direct light.
 */
export const BLENDER_WATTS_TO_LUMENS = 683;

/**
 * The factor a model's light intensities need, from the glTF's `asset.generator`.
 *
 * Only Blender's exporter is known to have applied the conversion; another
 * exporter's candela are left as they are rather than guessed at. The exporter's
 * "Unitless" mode skips the factor, but nothing in the file records which mode
 * was used, and agents export with the default.
 */
export function lightScaleFor(generator: string | null | undefined) {
  return generator?.startsWith("Khronos glTF Blender I/O") ? 1 / BLENDER_WATTS_TO_LUMENS : 1;
}

/**
 * Prepare a freshly loaded model's lights for the viewport, and return them.
 *
 * Besides the unit correction, the lights are made to cast shadows and the
 * meshes to cast and receive them. GLTFLoader leaves both off, and without them
 * a bulb inside a lamp shade lights the whole room straight through the shade.
 */
export function adaptModelLights(root: Object3D, generator: string | null | undefined) {
  const scale = lightScaleFor(generator);
  const lights: Light[] = [];
  root.traverse((object) => {
    if ((object as Light).isLight) {
      const light = object as Light;
      light.intensity *= scale;
      if (light.shadow) {
        light.castShadow = true;
        light.shadow.mapSize.set(1024, 1024);
        light.shadow.bias = -0.0005;
        light.shadow.normalBias = 0.02;
      }
      lights.push(light);
    } else if ((object as Mesh).isMesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });
  return lights;
}
