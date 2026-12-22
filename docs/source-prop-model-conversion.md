# Source prop model conversion plan

## Scope

This pipeline is for ordinary environment assets only: furniture, tools used as scenery, buildings, foliage, and other non-weapon props. It is not an addon installer and does not execute Lua.

## Source inputs

A Source model is not a single self-contained file. A supported model package may include:

- `.mdl` — model metadata and skeleton/animation references.
- `.vvd` — vertex data.
- `.dx90.vtx` or another matching `.vtx` variant — mesh/index data for the selected hardware format.
- `.vtx` companion variants — use only the variant compatible with the model and conversion environment.
- Referenced material and texture files — needed to reconstruct appearance.
- Any animation data referenced by the model, when present.

The converter must match companion files by model name and validate their headers/versions before importing. It must report missing or mismatched files rather than creating a misleading partial result.

## GLB output

For supported non-weapon props, export a glTF 2.0 binary (`.glb`) containing:

- Mesh geometry and UV coordinates.
- Materials and embedded textures where conversion is supported.
- Skeleton/skin data when the source model is rigged.
- Animation clips when valid source animation data is available.

A static prop may correctly produce a GLB with no animation clips. Do not invent animations when none exist.

## Runtime contract

The game should load the resulting GLB with Three.js GLTFLoader. If animation clips exist, create an AnimationMixer for the loaded scene and expose the clip names to the model preview/player. If there are no clips, display the model as static.

## Validation requirements

Before a converted bundle is accepted:

1. Confirm the GLB magic, version, and declared byte length.
2. Parse the glTF JSON chunk and verify buffer/image references.
3. Confirm all expected textures are embedded or included as safe relative dependencies.
4. Check that animation accessors, skins, and inverse-bind matrices are structurally valid when present.
5. Run a browser smoke test that loads the GLB and reports its mesh, material, skeleton, and animation-clip counts.

## Implementation status

This document defines the target contract only. The repository still needs a separately hosted, licensed Source-format importer/exporter worker and a real sample-based end-to-end test. The existing addon importer and IndexedDB storage should remain unchanged until that test passes.
