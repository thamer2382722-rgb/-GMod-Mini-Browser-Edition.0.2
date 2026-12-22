# Browser-ready scenery conversion pipeline

## Current state

The game stores imported addon files in IndexedDB. Mounting an addon exposes its original virtual paths; it does not convert Source Engine formats. Three.js can load browser-ready glTF/GLB, but it cannot directly load Source `.mdl` files.

This repository does **not** yet contain a working Source-to-GLB converter. Do not label an imported Source model as converted, rename its extension, or silently substitute another in-game model.

## Safe conversion boundary

The conversion pipeline is scoped to environment content: maps, buildings, landscape pieces, and non-weapon props.

A future converter should run outside the mobile browser (for example, a pinned Blender + SourceIO worker), because the importer is a desktop Blender add-on and is not a lightweight browser library. The converter must preserve material/texture dependencies and produce browser-ready glTF 2.0.

## Output contract

Place converted output under `scenery-bundle/` using only these roots:

- `maps/` — converted map scenes and their dependencies.
- `models/props/` — non-weapon environment props.
- `materials/` — texture dependencies.

Allowed output files: `.glb`, `.gltf`, `.bin`, `.png`, `.jpg`, `.jpeg`, and `.webp`.

Run the validator locally:

```sh
node scripts/validate-scenery-bundle.mjs scenery-bundle
```

GitHub Actions runs the same validation when the bundle or validator changes. It checks GLB headers/lengths, glTF JSON, dependency paths, approved output folders, and file types.

## Next implementation milestone

Add a separately hosted conversion worker that accepts only approved environment asset packages, invokes the pinned SourceIO/Blender importer, exports glTF 2.0, and returns a validated bundle. Keep the existing addon importer and IndexedDB schema unchanged until an end-to-end conversion has passed on a real sample.
