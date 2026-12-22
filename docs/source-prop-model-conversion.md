# Source prop model conversion

## Scope

This converter is for ordinary environment props only, stored under `models/props/`. Examples include furniture, foliage, scenery pieces, and buildings. It is not an addon installer and does not execute Lua.

## Converter added

The repository now includes `tools/sourceio_prop_to_glb.py`. It runs inside Blender and:

1. Requires exactly one `.mdl` under the input package's `models/props/` folder.
2. Checks for the matching `.vvd` and at least one `.vtx` companion before importing.
3. Calls SourceIO's MDL importer with material and animation import enabled.
4. Exports the imported Blender scene as a binary glTF `.glb`.
5. Reports mesh, armature, action, and output-size counts.

The script intentionally rejects MDL files outside `models/props/`. It does not rename Source files or treat an unconverted model as GLB.

## Required tools

- Blender 4.6 or newer.
- The SourceIO Blender add-on, installed and enabled.
- Blender's glTF 2.0 exporter (`io_scene_gltf2`).

SourceIO upstream: https://github.com/REDxEYE/SourceIO

The upstream SourceIO revision checked for this integration is pinned here for reproducibility:
`dad96226bf44c610986c9dafa3e0422ec47a8680`

SourceIO is MIT-licensed. It is a Blender add-on, not a browser-side JavaScript library. Blender and SourceIO must be installed on the machine running the conversion.

## Run it

Arrange one model package like this:

```text
input/
  models/
    props/
      example_prop/
        example_prop.mdl
        example_prop.vvd
        example_prop.dx90.vtx
        materials/
          ...
```

Then run Blender from a desktop environment where SourceIO is installed:

```sh
blender --background --python tools/sourceio_prop_to_glb.py -- \
  --input-root /path/to/input \
  --output /path/to/output/example_prop.glb
```

Keep the model's matching companion files and referenced material/texture content together so SourceIO can discover them. The exact supported companion variant depends on the model.

## Animation and materials

The script requests SourceIO animation import and exports Blender animations, skins, morph targets, and materials. The result depends on the particular model and its companion files. Static models legitimately produce no animation actions. Unsupported shaders or missing textures may need manual material repair; the converter reports counts but does not claim every Source material can be reproduced perfectly.

## Validation and runtime

Run the existing package validator on the resulting bundle:

```sh
node scripts/validate-scenery-bundle.mjs scenery-bundle
```

The game should load validated GLB output with Three.js GLTFLoader. If clips exist, the runtime can use AnimationMixer; if there are no clips, display the model as static.

## Current implementation status

The Blender-side conversion script is committed, but it has **not yet been run against a real Garry's Mod prop package** in this environment. Therefore, end-to-end import, animation fidelity, and texture fidelity are not yet verified. The existing addon importer and IndexedDB storage have not been changed. A real sample conversion and browser load test are still required before calling the pipeline production-ready.
